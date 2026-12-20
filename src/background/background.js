// background.js

if (typeof importScripts === "function") {
  importScripts("../shared/lms-parser.js", "../shared/notify-diff.js", "smart-notifier.js");
}

const SYNC_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000; // 7 ngày
const GHOST_TAB_WATCHDOG_MS = 90 * 1000; // Thu hồi Ghost Tab lịch học nếu kẹt quá 90s
const OFFSCREEN_THEME_PATH = "src/offscreen/theme-watcher.html";
const EXTENSION_ICON_SETS = {
  light: {
    16: "/assets/icons/light/icon-16.png",
    32: "/assets/icons/light/icon-32.png",
    48: "/assets/icons/light/icon-48.png",
    128: "/assets/icons/light/icon-128.png",
  },
  dark: {
    16: "/assets/icons/dark/icon-16.png",
    32: "/assets/icons/dark/icon-32.png",
    48: "/assets/icons/dark/icon-48.png",
    128: "/assets/icons/dark/icon-128.png",
  },
};
let isSyncTabSpawning = false; // Cờ khóa chống mở nhiều tab cùng lúc
let syncWatchdogTimer = null;
let offscreenCreatePromise = null;

// ==============================================================================
// 0A. AUTO-ICON SYNC (A1 LIGHT <-> A3 DARK) QUA CHROME OFFSCREEN MATCH_MEDIA
// ==============================================================================
async function hasThemeWatcherOffscreen() {
  if (!chrome.offscreen) return false;
  if (typeof chrome.runtime.getContexts === "function") {
    const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_THEME_PATH);
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  if (typeof chrome.offscreen.hasDocument === "function") {
    return await chrome.offscreen.hasDocument();
  }
  return false;
}

async function ensureThemeWatcherOffscreen() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== "function") {
    return false;
  }
  try {
    if (await hasThemeWatcherOffscreen()) return true;
    if (offscreenCreatePromise) {
      await offscreenCreatePromise;
      return true;
    }
    offscreenCreatePromise = chrome.offscreen.createDocument({
      url: OFFSCREEN_THEME_PATH,
      reasons: ["MATCH_MEDIA"],
      justification:
        "Watch Chrome/OS prefers-color-scheme changes to sync the extension toolbar icon between light (A1) and dark (A3) variants.",
    });
    await offscreenCreatePromise;
    return true;
  } catch (err) {
    // Ignore benign race where Chrome already created the single offscreen document
    if (!String(err?.message || err).includes("Only a single offscreen")) {
      console.warn("[IUH Background] Không thể tạo offscreen theme-watcher:", err);
    }
    return false;
  } finally {
    offscreenCreatePromise = null;
  }
}

async function closeThemeWatcherOffscreen() {
  if (!chrome.offscreen || typeof chrome.offscreen.closeDocument !== "function") {
    return;
  }
  try {
    if (await hasThemeWatcherOffscreen()) {
      await chrome.offscreen.closeDocument();
    }
  } catch (_) {}
}

async function loadIconImageData(mode) {
  const sizes = [16, 32, 48, 128];
  const imageData = {};
  for (const sz of sizes) {
    const url = chrome.runtime.getURL(`assets/icons/${mode}/icon-${sz}.png`);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${url}`);
    const blob = await resp.blob();
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(sz, sz);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, sz, sz);
    ctx.drawImage(bitmap, 0, 0, sz, sz);
    bitmap.close();
    imageData[sz] = ctx.getImageData(0, 0, sz, sz);
  }
  return imageData;
}

async function applyToolbarIcon(resolvedMode) {
  const mode = resolvedMode === "light" ? "light" : "dark";
  try {
    await chrome.action.setIcon({ path: EXTENSION_ICON_SETS[mode] });
  } catch (pathErr) {
    console.warn("[IUH Background] setIcon(path) lỗi, chuyển sang fallback imageData:", pathErr);
    try {
      const imageData = await loadIconImageData(mode);
      await chrome.action.setIcon({ imageData });
    } catch (fallbackErr) {
      console.warn("[IUH Background] setIcon(imageData) cũng thất bại:", fallbackErr);
    }
  }
}

async function syncExtensionThemeIcon(options = {}) {
  try {
    const syncData = await chrome.storage.sync.get(["uiTheme"]);
    const pref =
      options.pref ||
      (syncData.uiTheme === "light" || syncData.uiTheme === "dark"
        ? syncData.uiTheme
        : "system");

    if (pref === "light" || pref === "dark") {
      await applyToolbarIcon(pref);
      // Đóng offscreen document để tiết kiệm 100% RAM khi người dùng khóa theme cố định
      await closeThemeWatcherOffscreen();
      return;
    }

    // Chế độ "system" (Tự động theo Chrome/OS)
    if (typeof options.systemIsDark === "boolean") {
      await chrome.storage.local.set({ iuh_last_system_is_dark: options.systemIsDark });
      await applyToolbarIcon(options.systemIsDark ? "dark" : "light");
    } else {
      const localData = await chrome.storage.local.get(["iuh_last_system_is_dark"]);
      if (typeof localData.iuh_last_system_is_dark === "boolean") {
        await applyToolbarIcon(localData.iuh_last_system_is_dark ? "dark" : "light");
      }
    }

    const hadDoc = await hasThemeWatcherOffscreen();
    await ensureThemeWatcherOffscreen();
    // Nếu offscreen đã mở sẵn từ trước và chưa có systemIsDark mới, hỏi lại trạng thái hiện tại
    if (hadDoc && typeof options.systemIsDark !== "boolean") {
      try {
        const res = await chrome.runtime.sendMessage({ action: "querySystemTheme" });
        if (res && typeof res.isDark === "boolean") {
          await chrome.storage.local.set({ iuh_last_system_is_dark: res.isDark });
          await applyToolbarIcon(res.isDark ? "dark" : "light");
        }
      } catch (_) {}
    }
  } catch (err) {
    console.warn("[IUH Background] Lỗi đồng bộ icon theo theme:", err);
  }
}

syncExtensionThemeIcon();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync" && changes.uiTheme) {
    syncExtensionThemeIcon({ pref: changes.uiTheme.newValue || "system" });
  }
  if (
    areaName === "sync" &&
    (changes.notifyEnabled || changes.notifyInterval || changes.notifySettings) &&
    typeof ensureSmartNotifyAlarm === "function"
  ) {
    ensureSmartNotifyAlarm({ recreate: true });
  }
});

// ==============================================================================
// 0. DỌN DẸP RÁC (ORPHANED STATES) & ĐẢM BẢO HEARTBEAT ALARM
// ==============================================================================
// Ghi chú: rules.json tĩnh (manifest.json -> declarative_net_request) đã xử lý
// Origin/Referer cho extension XHR, nên không cần đăng ký dynamic rules trùng lặp.
async function ensureDkhpHeaderRules() {
  if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateDynamicRules) {
    return;
  }
  try {
    // Xóa các dynamic rules cũ (9001, 9002) nếu tồn tại để tránh trùng với rules.json
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [9001, 9002],
    });
  } catch (err) {
    console.warn("[IUH Background] Không thể dọn dẹp DNR dynamic rules cũ:", err);
  }
}

ensureDkhpHeaderRules();

// Đảm bảo alarm Heartbeat & Smart Notify luôn tồn tại ngay cả khi service worker thức dậy sau khi ngủ đông
chrome.alarms.get("iuhSessionHeartbeat", (existing) => {
  if (!existing) {
    chrome.alarms.create("iuhSessionHeartbeat", { periodInMinutes: 3 });
  }
});
if (typeof ensureSmartNotifyAlarm === "function") {
  ensureSmartNotifyAlarm();
}

// Hàm dùng chung để dọn dẹp state tồn đọng từ phiên trước
function clearZombieStates() {
  chrome.storage.local.remove(
    [
      "iuh_auto_sync_active",
      "runningSyncTabId",
      // Dọn state khảo sát để tránh survey_agent.js chạy khi user vô tình vào trang
      "iuh_auto_survey_running",
      "iuh_survey_current_index",
      "iuh_survey_urls",
      // Dọn khóa Sniper & cờ tự động đăng ký tồn đọng khi khởi động lại trình duyệt
      "iuh_dkhp_sniper_lock",
      "iuh_dkhp_autostart_pending",
    ],
    () => {
      console.log(
        "[IUH Background] 🧹 Đã dọn dẹp các cờ hiệu chạy ngầm tồn đọng.",
      );
    },
  );
}

function armSyncTabWatchdog(tabId) {
  if (syncWatchdogTimer) clearTimeout(syncWatchdogTimer);
  syncWatchdogTimer = setTimeout(() => {
    syncWatchdogTimer = null;
    chrome.storage.local.remove(["iuh_auto_sync_active", "runningSyncTabId"]);
    if (tabId) {
      chrome.tabs.remove(tabId, () => {
        const err = chrome.runtime.lastError;
      });
    }
    console.warn("[IUH Background] ⏱️ Đã tự động thu hồi Ghost Tab đồng bộ lịch quá thời gian chờ.");
  }, GHOST_TAB_WATCHDOG_MS);
}

// Chạy khi Extension được cài mới hoặc cập nhật
chrome.runtime.onInstalled.addListener(() => {
  ensureDkhpHeaderRules();
  syncExtensionThemeIcon();
  // Cứ mỗi 60 phút hệ thống sẽ thức dậy kiểm tra 1 lần xem đã quá 7 ngày chưa
  chrome.alarms.create("weeklyClientSyncCheck", { periodInMinutes: 60 });
  // Giữ phiên (Heartbeat) định kỳ mỗi 3 phút qua Alarm để chống Chrome throttle background tab
  chrome.alarms.create("iuhSessionHeartbeat", { periodInMinutes: 3 });
  if (typeof ensureSmartNotifyAlarm === "function") {
    ensureSmartNotifyAlarm({ recreate: true });
  }
  console.log(
    "[IUH Background] ⏱️ Đã khởi tạo bộ hẹn giờ tự động đồng bộ lịch & Heartbeat giữ phiên.",
  );
  clearZombieStates();
});

// Chạy mỗi khi người dùng mở lại Google Chrome
chrome.runtime.onStartup.addListener(() => {
  ensureDkhpHeaderRules();
  syncExtensionThemeIcon();
  chrome.alarms.get("weeklyClientSyncCheck", (existing) => {
    if (!existing) {
      chrome.alarms.create("weeklyClientSyncCheck", { periodInMinutes: 60 });
    }
  });
  chrome.alarms.get("iuhSessionHeartbeat", (existing) => {
    if (!existing) {
      chrome.alarms.create("iuhSessionHeartbeat", { periodInMinutes: 3 });
    }
  });
  if (typeof ensureSmartNotifyAlarm === "function") {
    ensureSmartNotifyAlarm();
  }
  clearZombieStates();
});

// ==============================================================================
// 1. HỆ THỐNG HẸN GIỜ (ALARM) TỰ ĐỘNG CHẠY NGẦM ĐỊNH KỲ (LỊCH HỌC & HEARTBEAT)
// ==============================================================================
function runBackgroundSessionHeartbeat() {
  chrome.tabs.query(
    {
      url: [
        "*://dkhp.iuh.edu.vn/*",
        "*://sv.iuh.edu.vn/*",
        "http://localhost:3080/*",
        "http://127.0.0.1:3080/*",
      ],
    },
    (tabs) => {
    if (!Array.isArray(tabs) || tabs.length === 0) return;
    tabs.forEach((tab) => {
      if (!tab || !tab.id) return;
      chrome.tabs.sendMessage(tab.id, { action: "heartbeatPing", force: false }, () => {
        const ignoreErr = chrome.runtime.lastError;
      });
    });
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "weeklyClientSyncCheck") {
    executePeriodicSync();
  } else if (alarm.name === "iuhSessionHeartbeat") {
    runBackgroundSessionHeartbeat();
  } else if (
    alarm.name === (typeof SMART_NOTIFY_ALARM_NAME !== "undefined" ? SMART_NOTIFY_ALARM_NAME : "iuhSmartNotifyCheck") &&
    typeof runSmartNotifyCheck === "function"
  ) {
    runSmartNotifyCheck({
      isSyncTabSpawningFn: () => isSyncTabSpawning,
      enableGhostTabFallback: true,
    }).catch((err) => {
      console.warn("[IUH Background] Smart Notify check error:", err);
    });
  }
});

if (chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    if (typeof handleNotificationClick === "function") {
      handleNotificationClick(notificationId).catch((err) => {
        console.warn("[IUH Background] Notification click error:", err);
      });
    }
  });
}

function executePeriodicSync() {
  chrome.storage.sync.get(["lastSyncTime", "autoSyncEnabled", "webAppUrl"], (data) => {
    // Nếu người dùng tắt tính năng đồng bộ tự động hoặc chưa cấu hình link GAS thì hủy bỏ
    if (data.autoSyncEnabled === false) return;
    if (!data.webAppUrl || !String(data.webAppUrl).trim()) return;

    const now = Date.now();
    const lastSync = data.lastSyncTime || 0;

    // Nếu đã trôi qua 7 ngày kể từ lần đồng bộ cuối cùng
    if (now - lastSync >= SYNC_INTERVAL_MS) {
      if (isSyncTabSpawning) return;
      isSyncTabSpawning = true;

      console.log(
        `[IUH Background] 🚀 Đã đến hạn 7 ngày. Khởi chạy Ghost Tab cào lịch tự động...`,
      );

      // Xóa tab kẹt nếu có
      chrome.storage.local.get(["runningSyncTabId"], (localData) => {
        if (localData.runningSyncTabId) {
          chrome.tabs.remove(localData.runningSyncTabId, () => {
            const err = chrome.runtime.lastError;
          });
        }

        // Mở Ghost Tab chạy ngầm để đồng bộ lịch
        chrome.storage.local.set({ iuh_auto_sync_active: true }, () => {
          chrome.tabs.create(
            {
              url: "https://sv.iuh.edu.vn/lich-theo-tuan.html",
              active: false, // CHẠY NGẦM: Không chiếm focus màn hình của user
              pinned: true, // CHẠY NGẦM: Ghim nhỏ lại ở góc
            },
            (tab) => {
              if (tab && tab.id) {
                chrome.storage.local.set({ runningSyncTabId: tab.id });
                armSyncTabWatchdog(tab.id);
              }
              setTimeout(() => {
                isSyncTabSpawning = false;
              }, 2000);
            },
          );
        });
      });
    }
  });
}

// ==============================================================================
// 2. BỘ LẮNG NGHE TIN NHẮN TỪ DASHBOARD (ĐIỀU KHIỂN & AUTOMATION)
// ==============================================================================
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // ---------------------------------------------------------
  // [MODULE 0: THEME & AUTO-ICON] ĐỒNG BỘ ICON A1 <-> A3
  // ---------------------------------------------------------
  if (request.action === "systemThemeChanged") {
    syncExtensionThemeIcon({ systemIsDark: Boolean(request.isDark) });
    return;
  }

  if (request.action === "setUiTheme") {
    const nextPref =
      request.theme === "light" || request.theme === "dark"
        ? request.theme
        : "system";
    chrome.storage.sync.set({ uiTheme: nextPref }, () => {
      syncExtensionThemeIcon({
        pref: nextPref,
        systemIsDark:
          typeof request.systemIsDark === "boolean"
            ? request.systemIsDark
            : undefined,
      });
      try {
        sendResponse({ ok: true, theme: nextPref });
      } catch (_) {}
    });
    return true;
  }

  // ---------------------------------------------------------
  // [MODULE 0B: SMART NOTIFICATIONS (R5)]
  // ---------------------------------------------------------
  if (request.action === "runSmartNotifyCheckNow") {
    if (typeof runSmartNotifyCheck !== "function") {
      sendResponse({ ok: false, error: "SmartNotifier not loaded" });
      return false;
    }
    runSmartNotifyCheck({
      force: true,
      isSyncTabSpawningFn: () => isSyncTabSpawning,
      enableGhostTabFallback: true,
    })
      .then((res) => {
        try {
          sendResponse({ ok: true, ...res });
        } catch (_) {}
      })
      .catch((err) => {
        try {
          sendResponse({ ok: false, error: err?.message || String(err) });
        } catch (_) {}
      });
    return true;
  }

  if (request.action === "updateNotifySettings") {
    if (typeof ensureSmartNotifyAlarm !== "function") {
      sendResponse({ ok: false, error: "SmartNotifier not loaded" });
      return false;
    }
    ensureSmartNotifyAlarm({
      settings: request.settings || undefined,
      recreate: true,
    })
      .then((res) => {
        try {
          sendResponse({ ok: true, ...res });
        } catch (_) {}
      })
      .catch((err) => {
        try {
          sendResponse({ ok: false, error: err?.message || String(err) });
        } catch (_) {}
      });
    return true;
  }

  // ---------------------------------------------------------
  // [MODULE 1: LỊCH HỌC] ĐÓNG GHOST TAB (Tự động & Thủ công)
  // ---------------------------------------------------------
  if (
    request.action === "syncComplete" ||
    request.action === "manualSyncComplete"
  ) {
    console.log(
      `[IUH Background] Xử lý đóng Ghost Tab sau sự kiện: ${request.action}`,
    );

    if (syncWatchdogTimer) {
      clearTimeout(syncWatchdogTimer);
      syncWatchdogTimer = null;
    }

    // Cập nhật lại mốc thời gian để 7 ngày sau Alarm mới kêu tiếp
    chrome.storage.sync.set({ lastSyncTime: Date.now() });
    chrome.storage.local.remove("iuh_auto_sync_active");

    chrome.storage.local.get(["runningSyncTabId"], (data) => {
      const tabId =
        data.runningSyncTabId || (sender.tab ? sender.tab.id : null);
      if (tabId) {
        chrome.tabs.update(tabId, { pinned: false }, () => {
          const ignoreErr = chrome.runtime.lastError;
          chrome.tabs.remove(tabId, () => {
            const ignoreRemoveErr = chrome.runtime.lastError;
            chrome.storage.local.remove("runningSyncTabId");
            console.log(
              "[IUH Background] ✅ Đã dọn dẹp Ghost Tab đồng bộ lịch thành công.",
            );
          });
        });
      }
    });
  }

  // ---------------------------------------------------------
  // [MODULE 1: LỊCH HỌC] KÍCH HOẠT CÀO LỊCH HỌC TỪ DASHBOARD
  // ---------------------------------------------------------
  if (request.action === "triggerManualScheduleSync") {
    if (isSyncTabSpawning) return;
    isSyncTabSpawning = true;
    console.log(
      "[IUH Background] 📅 Kích hoạt Ghost Tab đồng bộ lịch từ Dashboard.",
    );

    chrome.storage.local.get(["runningSyncTabId"], (data) => {
      if (data.runningSyncTabId) {
        chrome.tabs.remove(data.runningSyncTabId, () => {
          const err = chrome.runtime.lastError;
        });
      }

      chrome.storage.local.set({ iuh_auto_sync_active: true }, () => {
        chrome.tabs.create(
          {
            url: "https://sv.iuh.edu.vn/lich-theo-tuan.html",
            active: false,
            pinned: true,
          },
          (tab) => {
            if (tab && tab.id) {
              chrome.storage.local.set({ runningSyncTabId: tab.id });
              armSyncTabWatchdog(tab.id);
            }
            setTimeout(() => {
              isSyncTabSpawning = false;
            }, 2000);
          },
        );
      });
    });
  }

  // ---------------------------------------------------------
  // [MODULE 2: KHẢO SÁT TỰ ĐỘNG] CÁC LỆNH ĐIỀU PHỐI KHẢO SÁT
  // ---------------------------------------------------------
  if (request.action === "triggerAutoSurvey") {
    console.log("[IUH Background] 📝 Kích hoạt luồng khảo sát tự động.");
    // BUG FIX: Phải set flag TRƯỚC khi mở tab. Nếu không, survey_agent.js sẽ
    // luôn return early tại dòng `if (!state.iuh_auto_survey_running) return`.
    chrome.storage.local.set(
      {
        iuh_auto_survey_running: true,
        iuh_survey_current_index: 0,
        iuh_survey_urls: [],
      },
      () => {
        chrome.tabs.create({
          url: "https://sv.iuh.edu.vn/sinh-vien/danh-sach-khao-sat.html",
          active: false,
          pinned: true,
        });
      },
    );
  }

  if (request.action === "openAndPinSurveyTab") {
    chrome.tabs.create(
      { url: request.url, pinned: true, active: true },
      (tab) => {
        sendResponse({ success: true, tabId: tab.id });
      },
    );
    return true; // Giữ cổng kết nối mở cho sendResponse bất đồng bộ
  }

  if (request.action === "closeSurveyTab") {
    const tabId = sender.tab ? sender.tab.id : null;
    if (tabId) {
      chrome.tabs.update(tabId, { pinned: false }, () => {
        chrome.tabs.remove(tabId);
      });
    }
  }

  // ---------------------------------------------------------
  // [MODULE 3: SESSION RENEW] GHOST TAB TỰ ĐĂNG NHẬP NGẦM
  // ---------------------------------------------------------
  if (request.action === "renewSessionViaGhostTab") {
    console.log(
      "[IUH Background] 🔑 Kích hoạt Ghost Tab khôi phục Session đăng nhập.",
    );

    chrome.tabs.create(
      {
        url: "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html?auto_sync_mode=1",
        active: false, // CHẠY NGẦM: Mở tab ẩn ở nền, không cướp focus khỏi tab hiện tại
        pinned: true,
      },
      (tab) => {
        if (!tab || !tab.id) {
          sendResponse({ success: false });
          return;
        }
        let settled = false;
        let timeoutId = null;

        const cleanupAll = () => {
          chrome.runtime.onMessage.removeListener(authMsgListener);
          chrome.tabs.onRemoved.removeListener(tabRemovedListener);
          if (timeoutId) {
            clearTimeout(timeoutId);
            timeoutId = null;
          }
        };

        const finishRenew = (ok, shouldCloseTab) => {
          if (settled) return;
          settled = true;
          cleanupAll();

          const finalize = () => {
            try {
              sendResponse({ success: ok });
            } catch (_) {}
          };

          if (shouldCloseTab) {
            setTimeout(() => {
              chrome.tabs.update(tab.id, { pinned: false }, () => {
                const ignoreErr = chrome.runtime.lastError;
                chrome.tabs.remove(tab.id, () => {
                  const ignoreRemoveErr = chrome.runtime.lastError;
                  finalize();
                });
              });
            }, 1200);
          } else {
            finalize();
          }
        };

        // Xác nhận chắc chắn từ autologin.js rằng trang đã tải xong và KHÔNG còn form đăng nhập
        const authMsgListener = (msg, msgSender) => {
          if (
            msg &&
            msg.action === "iuhSessionVerifiedAuthenticated" &&
            msgSender.tab &&
            msgSender.tab.id === tab.id
          ) {
            console.log(
              "[IUH Background] ✅ Đã xác thực Session thực tế thành công. Đóng Ghost Tab...",
            );
            finishRenew(true, true);
          }
        };

        const tabRemovedListener = (removedTabId) => {
          if (removedTabId === tab.id) {
            finishRenew(false, false);
          }
        };

        chrome.runtime.onMessage.addListener(authMsgListener);
        chrome.tabs.onRemoved.addListener(tabRemovedListener);

        // Timeout an toàn 45 giây nếu sai mật khẩu hoặc captcha lỗi liên tục
        timeoutId = setTimeout(() => {
          console.warn("[IUH Background] ⏱️ Hết thời gian chờ khôi phục Session (45s).");
          finishRenew(false, true);
        }, 45000);
      },
    );

    return true; // 🚨 BẮT BUỘC có dòng này để giữ cổng giao tiếp mở chờ tiến trình bất đồng bộ phản hồi
  }
});

// ==============================================================================
// 3. BẮT SỰ KIỆN KHI CLICK VÀO ICON CỦA EXTENSION TRÊN THANH TOOLBAR
// ==============================================================================
chrome.action.onClicked.addListener((tab) => {
  // Mở trang SPA Dashboard mới thay vì trang options cũ (portal.js sẽ tự đặt zoom 75% sau khi trang nạp xong)
  chrome.tabs.create({
    url: chrome.runtime.getURL("src/dashboard/portal.html"),
  });
});
