// src/background/smart-notifier.js
// UMD / MV3 Service Worker module for Smart Background Notifications (Feature R5).
// Sequential checks with 400ms gaps, 15s AbortController timeouts, baseline invariants,
// A1/A3 icon selection, chrome.notifications alerts, and capped 50-item history.

(function (root, factory) {
  const deps = {
    notifyDiff:
      typeof module === "object" && module.exports && typeof require === "function"
        ? require("../shared/notify-diff.js")
        : root.IuhNotifyDiff || root,
    lmsParser:
      typeof module === "object" && module.exports && typeof require === "function"
        ? require("../shared/lms-parser.js")
        : root.IuhLmsParser || root,
  };
  const api = factory(root, deps);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root && typeof root === "object") {
    root.IuhSmartNotifier = api;
    for (const key of Object.keys(api)) {
      if (typeof root[key] === "undefined") {
        root[key] = api[key];
      }
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (root, deps) {
  "use strict";

  const SMART_NOTIFY_ALARM_NAME = "iuhSmartNotifyCheck";
  const INTER_REQUEST_DELAY_MS = 400;
  const FETCH_TIMEOUT_MS = 15000;
  const HISTORY_MAX_ITEMS = 50;
  const GHOST_FALLBACK_WATCHDOG_MS = 45000;

  const SV_GRADES_URL = "https://sv.iuh.edu.vn/ket-qua-hoc-tap.html";
  const SV_SCHEDULE_URL = "https://sv.iuh.edu.vn/lich-theo-tuan.html";
  const LMS_MY_URL = "https://lms.iuh.edu.vn/my/";
  const LMS_AJAX_URL = "https://lms.iuh.edu.vn/lib/ajax/service.php";

  const STORAGE_KEYS = Object.freeze({
    BASELINE_GRADES: "iuh_notify_baseline_grades",
    BASELINE_SCHEDULE: "iuh_notify_baseline_schedule",
    SENT_LMS_KEYS: "iuh_notify_sent_lms_keys",
    HISTORY: "iuh_notify_history",
    CLICK_URLS: "iuh_notify_click_urls",
    LAST_CHECK_AT: "iuh_notify_last_check_at",
    LAST_CHECK_SUMMARY: "iuh_notify_last_check_summary",
  });

  let isCheckRunning = false;

  function sleep(ms) {
    if (!ms || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function storageGet(area, keys) {
    return new Promise((resolve) => {
      if (!area || typeof area.get !== "function") {
        resolve({});
        return;
      }
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        resolve(res && typeof res === "object" ? res : {});
      };
      try {
        const ret = area.get(keys, done);
        if (ret && typeof ret.then === "function") {
          ret.then(done, () => done({}));
        }
      } catch (_) {
        done({});
      }
    });
  }

  function storageSet(area, obj) {
    return new Promise((resolve) => {
      if (!area || typeof area.set !== "function") {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        const ret = area.set(obj, done);
        if (ret && typeof ret.then === "function") {
          ret.then(done, done);
        } else if (area.set.length < 2) {
          // Synchronous mock without callback
          done();
        }
      } catch (_) {
        done();
      }
    });
  }

  function alarmsGet(alarmsApi, name) {
    return new Promise((resolve) => {
      if (!alarmsApi || typeof alarmsApi.get !== "function") {
        resolve(null);
        return;
      }
      let settled = false;
      const done = (alarm) => {
        if (settled) return;
        settled = true;
        resolve(alarm || null);
      };
      try {
        const ret = alarmsApi.get(name, done);
        if (ret && typeof ret.then === "function") {
          ret.then(done, () => done(null));
        }
      } catch (_) {
        done(null);
      }
    });
  }

  function alarmsCreate(alarmsApi, name, info) {
    return new Promise((resolve) => {
      if (!alarmsApi || typeof alarmsApi.create !== "function") {
        resolve();
        return;
      }
      try {
        const ret = alarmsApi.create(name, info);
        if (ret && typeof ret.then === "function") {
          ret.then(resolve, resolve);
        } else {
          resolve();
        }
      } catch (_) {
        resolve();
      }
    });
  }

  function alarmsClear(alarmsApi, name) {
    return new Promise((resolve) => {
      if (!alarmsApi || typeof alarmsApi.clear !== "function") {
        resolve();
        return;
      }
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      try {
        const ret = alarmsApi.clear(name, done);
        if (ret && typeof ret.then === "function") {
          ret.then(done, done);
        } else if (alarmsApi.clear.length < 2) {
          done();
        }
      } catch (_) {
        done();
      }
    });
  }

  function createNotification(notificationsApi, notifId, options) {
    return new Promise((resolve) => {
      if (!notificationsApi || typeof notificationsApi.create !== "function") {
        resolve(notifId);
        return;
      }
      let settled = false;
      const done = (id) => {
        if (settled) return;
        settled = true;
        resolve(id || notifId);
      };
      try {
        const ret = notificationsApi.create(notifId, options, done);
        if (ret && typeof ret.then === "function") {
          ret.then(done, () => done(notifId));
        } else if (notificationsApi.create.length < 3) {
          done(notifId);
        }
      } catch (_) {
        done(notifId);
      }
    });
  }

  function getNotifyDiff(override) {
    if (override) return override;
    if (root && root.IuhNotifyDiff) return root.IuhNotifyDiff;
    return deps.notifyDiff;
  }

  function getLmsParser(override) {
    if (override) return override;
    if (root && root.IuhLmsParser) return root.IuhLmsParser;
    return deps.lmsParser;
  }

  async function getNotifySettings(chromeApi = root?.chrome, notifyDiffOverride = null) {
    const nd = getNotifyDiff(notifyDiffOverride);
    const defaults = nd.DEFAULT_NOTIFY_SETTINGS || {
      enabled: true,
      intervalMinutes: 30,
      notifyNewGrades: true,
      notifyNewExams: true,
      notifyScheduleChanges: true,
      notifyLmsDeadlines: true,
      lmsRemindHours: [24, 3],
    };

    const syncArea = chromeApi?.storage?.sync;
    const raw = await storageGet(syncArea, [
      "notifyEnabled",
      "notifyInterval",
      "notifyNewGrades",
      "notifyNewExams",
      "notifyScheduleChanges",
      "notifyLmsDeadlines",
      "lmsRemindHours",
      "notifySettings",
    ]);

    const nested = raw.notifySettings && typeof raw.notifySettings === "object"
      ? raw.notifySettings
      : {};

    const enabled =
      raw.notifyEnabled !== undefined
        ? Boolean(raw.notifyEnabled)
        : nested.enabled !== undefined
          ? Boolean(nested.enabled)
          : defaults.enabled;

    const rawInterval = Number(
      raw.notifyInterval !== undefined ? raw.notifyInterval : nested.intervalMinutes,
    );
    const intervalMinutes =
      Number.isFinite(rawInterval) && rawInterval >= 1 ? rawInterval : defaults.intervalMinutes;

    const notifyNewGrades =
      raw.notifyNewGrades !== undefined
        ? Boolean(raw.notifyNewGrades)
        : nested.notifyNewGrades !== undefined
          ? Boolean(nested.notifyNewGrades)
          : defaults.notifyNewGrades;

    const notifyNewExams =
      raw.notifyNewExams !== undefined
        ? Boolean(raw.notifyNewExams)
        : nested.notifyNewExams !== undefined
          ? Boolean(nested.notifyNewExams)
          : defaults.notifyNewExams;

    const notifyScheduleChanges =
      raw.notifyScheduleChanges !== undefined
        ? Boolean(raw.notifyScheduleChanges)
        : nested.notifyScheduleChanges !== undefined
          ? Boolean(nested.notifyScheduleChanges)
          : defaults.notifyScheduleChanges;

    const notifyLmsDeadlines =
      raw.notifyLmsDeadlines !== undefined
        ? Boolean(raw.notifyLmsDeadlines)
        : nested.notifyLmsDeadlines !== undefined
          ? Boolean(nested.notifyLmsDeadlines)
          : defaults.notifyLmsDeadlines;

    const remindSource = Array.isArray(raw.lmsRemindHours)
      ? raw.lmsRemindHours
      : Array.isArray(nested.lmsRemindHours)
        ? nested.lmsRemindHours
        : defaults.lmsRemindHours;
    const lmsRemindHours = remindSource
      .map((h) => Number(h))
      .filter((h) => Number.isFinite(h) && h > 0);

    return {
      enabled,
      intervalMinutes,
      notifyNewGrades,
      notifyNewExams,
      notifyScheduleChanges,
      notifyLmsDeadlines,
      lmsRemindHours: lmsRemindHours.length > 0 ? lmsRemindHours : [24, 3],
    };
  }

  async function resolveNotificationIconUrl(chromeApi = root?.chrome) {
    const syncData = await storageGet(chromeApi?.storage?.sync, ["uiTheme"]);
    let mode = "dark";
    if (syncData.uiTheme === "light") {
      mode = "light";
    } else if (syncData.uiTheme === "dark") {
      mode = "dark";
    } else {
      const localData = await storageGet(chromeApi?.storage?.local, [
        "iuh_last_system_is_dark",
      ]);
      if (localData.iuh_last_system_is_dark === false) {
        mode = "light";
      }
    }

    const relPath = `assets/icons/${mode}/icon-128.png`;
    if (chromeApi?.runtime && typeof chromeApi.runtime.getURL === "function") {
      try {
        return chromeApi.runtime.getURL(relPath);
      } catch (_) {}
    }
    return `/${relPath}`;
  }

  async function fetchWithTimeout(fetchFn, url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => {
          try {
            controller.abort();
          } catch (_) {}
        }, timeoutMs)
      : null;

    try {
      const fetchOptions = {
        ...options,
        credentials: "include",
        cache: "no-store",
      };
      if (controller) {
        fetchOptions.signal = controller.signal;
      }
      return await fetchFn(url, fetchOptions);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function addDaysToFirstDateStr(rawDateStr, addDays) {
    const str = String(rawDateStr || "").trim();
    if (!str) return null;

    let d;
    let format = "dmy";
    const dmyMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (dmyMatch) {
      d = new Date(
        Date.UTC(
          parseInt(dmyMatch[3], 10),
          parseInt(dmyMatch[2], 10) - 1,
          parseInt(dmyMatch[1], 10),
        ),
      );
      format = "dmy";
    } else if (isoMatch) {
      d = new Date(
        Date.UTC(
          parseInt(isoMatch[1], 10),
          parseInt(isoMatch[2], 10) - 1,
          parseInt(isoMatch[3], 10),
        ),
      );
      format = "iso";
    } else {
      return null;
    }

    d.setUTCDate(d.getUTCDate() + addDays);
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(d.getUTCDate()).padStart(2, "0");
    return format === "iso" ? `${yyyy}-${mm}-${dd}` : `${dd}/${mm}/${yyyy}`;
  }

  function mergeScheduleSlots(existingSlots, incomingSlots) {
    const map = new Map();
    const pushSlot = (slot) => {
      if (!slot) return;
      const key = `${slot.date}|${slot.startTiet}-${slot.endTiet}|${String(slot.subject || "").trim().toLowerCase()}|${slot.type || ""}`;
      map.set(key, slot);
    };
    for (const s of Array.isArray(existingSlots) ? existingSlots : []) pushSlot(s);
    for (const s of Array.isArray(incomingSlots) ? incomingSlots : []) pushSlot(s);
    return Array.from(map.values());
  }

  async function defaultGhostTabScheduleScrape(chromeApi) {
    if (
      !chromeApi?.tabs?.create ||
      !chromeApi?.tabs?.remove ||
      !chromeApi?.runtime?.onMessage
    ) {
      return { status: "PARSE_UNAVAILABLE", slots: [] };
    }

    return new Promise((resolve) => {
      let settled = false;
      let createdTabId = null;
      let watchdog = null;

      const finish = (res) => {
        if (settled) return;
        settled = true;
        if (watchdog) clearTimeout(watchdog);
        try {
          chromeApi.runtime.onMessage.removeListener(msgListener);
        } catch (_) {}
        if (createdTabId) {
          try {
            chromeApi.tabs.remove(createdTabId, () => {});
          } catch (_) {}
        }
        resolve(res);
      };

      const msgListener = (msg, sender) => {
        if (
          msg &&
          msg.action === "smartNotifyScheduleScraped" &&
          (!createdTabId || !sender?.tab?.id || sender.tab.id === createdTabId)
        ) {
          finish({
            status: Array.isArray(msg.slots) ? "OK" : "PARSE_UNAVAILABLE",
            slots: Array.isArray(msg.slots) ? msg.slots : [],
          });
        }
      };

      chromeApi.runtime.onMessage.addListener(msgListener);
      watchdog = setTimeout(() => {
        finish({ status: "PARSE_UNAVAILABLE", slots: [] });
      }, GHOST_FALLBACK_WATCHDOG_MS);

      chromeApi.tabs.create(
        {
          url: SV_SCHEDULE_URL,
          active: false,
          pinned: true,
        },
        (tab) => {
          if (!tab || !tab.id) {
            finish({ status: "PARSE_UNAVAILABLE", slots: [] });
            return;
          }
          createdTabId = tab.id;
        },
      );
    });
  }

  async function appendNotifyHistory(chromeApi, items, nowMs = Date.now()) {
    if (!Array.isArray(items) || items.length === 0) return [];
    const localArea = chromeApi?.storage?.local;
    const existingData = await storageGet(localArea, [
      STORAGE_KEYS.HISTORY,
      STORAGE_KEYS.CLICK_URLS,
    ]);
    const prevHistory = Array.isArray(existingData[STORAGE_KEYS.HISTORY])
      ? existingData[STORAGE_KEYS.HISTORY]
      : [];
    const prevClickMap =
      existingData[STORAGE_KEYS.CLICK_URLS] &&
      typeof existingData[STORAGE_KEYS.CLICK_URLS] === "object"
        ? { ...existingData[STORAGE_KEYS.CLICK_URLS] }
        : {};

    const newEntries = items.map((item) => {
      prevClickMap[item.notifId] = item.url || "src/dashboard/portal.html";
      return {
        id: item.notifId,
        category: item.category,
        title: item.title,
        message: item.message,
        url: item.url || "",
        createdAt: item.createdAt || nowMs,
      };
    });

    const mergedHistory = [...newEntries, ...prevHistory].slice(0, HISTORY_MAX_ITEMS);

    // Keep click map bounded to latest 100 entries
    const clickEntries = Object.entries(prevClickMap);
    const boundedClickMap =
      clickEntries.length > 100
        ? Object.fromEntries(clickEntries.slice(clickEntries.length - 100))
        : prevClickMap;

    await storageSet(localArea, {
      [STORAGE_KEYS.HISTORY]: mergedHistory,
      [STORAGE_KEYS.CLICK_URLS]: boundedClickMap,
    });
    return mergedHistory;
  }

  /**
   * Run sequential background checks:
   *  1. Grades (sv.iuh.edu.vn/ket-qua-hoc-tap.html)
   *  2. 400ms gap -> Weekly schedule +3 weeks (sv.iuh.edu.vn/lich-theo-tuan.html)
   *  3. 400ms gap -> LMS deadlines (lms.iuh.edu.vn/my/ -> /lib/ajax/service.php)
   */
  async function runSmartNotifyCheck(options = {}) {
    if (isCheckRunning && !options.allowConcurrent) {
      return { skipped: true, reason: "already_running", notifications: [] };
    }

    isCheckRunning = true;
    try {
      const chromeApi = options.chrome || root?.chrome;
      const fetchFn = options.fetch || root?.fetch;
      const notifyDiff = getNotifyDiff(options.notifyDiff);
      const lmsParser = getLmsParser(options.lmsParser);
      const delayMs =
        typeof options.delayMs === "number" ? options.delayMs : INTER_REQUEST_DELAY_MS;
      const timeoutMs =
        typeof options.timeoutMs === "number" ? options.timeoutMs : FETCH_TIMEOUT_MS;
      const nowMs = typeof options.nowMs === "number" ? options.nowMs : Date.now();
      const nowSec = Math.floor(nowMs / 1000);

      const settings =
        options.settings || (await getNotifySettings(chromeApi, notifyDiff));
      if (settings.enabled === false && !options.force) {
        return { skipped: true, reason: "disabled", notifications: [] };
      }
      if (typeof fetchFn !== "function") {
        return { skipped: true, reason: "no_fetch", notifications: [] };
      }

      const localArea = chromeApi?.storage?.local;
      const pendingAlerts = [];
      const summary = {
        checkedAt: nowMs,
        gradesStatus: "SKIPPED",
        scheduleStatus: "SKIPPED",
        lmsStatus: "SKIPPED",
        emittedCount: 0,
      };

      // -----------------------------------------------------------------------
      // 1. CHECK GRADES
      // -----------------------------------------------------------------------
      if (settings.notifyNewGrades) {
        try {
          const res = await fetchWithTimeout(
            fetchFn,
            SV_GRADES_URL,
            { method: "GET" },
            timeoutMs,
          );
          const html = res && typeof res.text === "function" ? await res.text() : "";
          const parsed = notifyDiff.parseGradesSummaryFromHtml(
            html,
            res?.url || SV_GRADES_URL,
          );
          summary.gradesStatus = parsed.status;

          if (parsed.status === "OK") {
            const stored = await storageGet(localArea, [STORAGE_KEYS.BASELINE_GRADES]);
            const prevBaseline = stored[STORAGE_KEYS.BASELINE_GRADES] || null;
            if (
              Array.isArray(prevBaseline) &&
              prevBaseline.length > 0 &&
              (!Array.isArray(parsed.semesters) || parsed.semesters.length === 0)
            ) {
              summary.gradesStatus = "PARSE_UNAVAILABLE";
            } else {
              const diffRes = notifyDiff.diffGradesSnapshot(prevBaseline, parsed.semesters);
              await storageSet(localArea, {
                [STORAGE_KEYS.BASELINE_GRADES]: diffRes.nextSnapshot,
              });
              if (!diffRes.isBaselineSeed && diffRes.notifications.length > 0) {
                pendingAlerts.push(...diffRes.notifications);
              }
            }
          }
        } catch (err) {
          summary.gradesStatus = "ERROR";
        }
      }

      // -----------------------------------------------------------------------
      // 2. CHECK SCHEDULE & EXAMS (400ms gap, +1..+3 weeks)
      // -----------------------------------------------------------------------
      if (settings.notifyNewExams || settings.notifyScheduleChanges) {
        await sleep(delayMs);
        try {
          const res = await fetchWithTimeout(
            fetchFn,
            SV_SCHEDULE_URL,
            { method: "GET" },
            timeoutMs,
          );
          const html = res && typeof res.text === "function" ? await res.text() : "";
          const finalUrl = res?.url || SV_SCHEDULE_URL;
          let parsed = notifyDiff.parseScheduleSlotsFromHtml(html, finalUrl);

          if (parsed.status === "OK") {
            let mergedSlots = [...parsed.slots];
            const meta =
              typeof notifyDiff.extractScheduleAjaxMeta === "function"
                ? notifyDiff.extractScheduleAjaxMeta(html)
                : { firstDateOffWeek: null, endpoint: null };

            if (meta && meta.endpoint && meta.firstDateOffWeek) {
              const endpointUrl = meta.endpoint.startsWith("http")
                ? meta.endpoint
                : `https://sv.iuh.edu.vn${meta.endpoint.startsWith("/") ? "" : "/"}${meta.endpoint}`;

              for (let weekOffset = 1; weekOffset <= 3; weekOffset++) {
                const nextDateStr = addDaysToFirstDateStr(
                  meta.firstDateOffWeek,
                  weekOffset * 7,
                );
                if (!nextDateStr) break;

                await sleep(delayMs);
                try {
                  const params = new URLSearchParams({
                    pNgayHienTai: nextDateStr,
                  });
                  if (meta.verificationToken) {
                    params.set("__RequestVerificationToken", meta.verificationToken);
                  }
                  const wkRes = await fetchWithTimeout(
                    fetchFn,
                    endpointUrl,
                    {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                      },
                      body: params.toString(),
                    },
                    timeoutMs,
                  );
                  const wkHtml =
                    wkRes && typeof wkRes.text === "function" ? await wkRes.text() : "";
                  const wkParsed = notifyDiff.parseScheduleSlotsFromHtml(
                    wkHtml,
                    wkRes?.url || endpointUrl,
                  );
                  if (wkParsed.status === "OK") {
                    mergedSlots = mergeScheduleSlots(mergedSlots, wkParsed.slots);
                  } else if (wkParsed.status === "REQUIRE_LOGIN") {
                    break;
                  }
                } catch (_) {
                  break;
                }
              }
            }

            parsed = { status: "OK", slots: mergedSlots };
          } else if (parsed.status === "PARSE_UNAVAILABLE") {
            // Single gated Ghost Tab fallback if CSR-only and no sync tab is already spawning
            const syncFlagData = await storageGet(localArea, ["iuh_auto_sync_active"]);
            const isSpawning =
              typeof options.isSyncTabSpawningFn === "function"
                ? Boolean(options.isSyncTabSpawningFn())
                : Boolean(root?.isSyncTabSpawning);
            if (!isSpawning && !syncFlagData.iuh_auto_sync_active) {
              const ghostFn =
                options.ghostTabFallbackFn ||
                (options.enableGhostTabFallback ? defaultGhostTabScheduleScrape : null);
              if (typeof ghostFn === "function") {
                const ghostRes = await ghostFn(chromeApi);
                if (ghostRes && ghostRes.status === "OK") {
                  parsed = ghostRes;
                }
              }
            }
          }

          summary.scheduleStatus = parsed.status;

          if (parsed.status === "OK") {
            const stored = await storageGet(localArea, [
              STORAGE_KEYS.BASELINE_SCHEDULE,
            ]);
            const prevSlots = stored[STORAGE_KEYS.BASELINE_SCHEDULE] || null;
            const diffRes = notifyDiff.diffScheduleSnapshot(prevSlots, parsed.slots);
            await storageSet(localArea, {
              [STORAGE_KEYS.BASELINE_SCHEDULE]: diffRes.nextSnapshot,
            });
            if (!diffRes.isBaselineSeed && diffRes.notifications.length > 0) {
              for (const n of diffRes.notifications) {
                if (n.category === "new_exam" && settings.notifyNewExams) {
                  pendingAlerts.push(n);
                } else if (
                  n.category === "schedule_change" &&
                  settings.notifyScheduleChanges
                ) {
                  pendingAlerts.push(n);
                }
              }
            }
          }
        } catch (err) {
          summary.scheduleStatus = "ERROR";
        }
      }

      // -----------------------------------------------------------------------
      // 3. CHECK LMS DEADLINES (400ms gap)
      // -----------------------------------------------------------------------
      if (settings.notifyLmsDeadlines) {
        await sleep(delayMs);
        try {
          const myRes = await fetchWithTimeout(
            fetchFn,
            LMS_MY_URL,
            { method: "GET" },
            timeoutMs,
          );
          const myHtml =
            myRes && typeof myRes.text === "function" ? await myRes.text() : "";
          const myUrl = myRes?.url || LMS_MY_URL;

          if (lmsParser.isMoodleLoginPage(myHtml, myUrl)) {
            summary.lmsStatus = "REQUIRE_LOGIN";
          } else {
            const sesskey = lmsParser.extractMoodleSesskey(myHtml);
            if (!sesskey) {
              summary.lmsStatus = "REQUIRE_LOGIN";
            } else {
              await sleep(delayMs);
              const methodname = "core_calendar_get_action_events_by_timesort";
              const ajaxUrl = `${LMS_AJAX_URL}?sesskey=${encodeURIComponent(sesskey)}&info=${encodeURIComponent(methodname)}`;
              const ajaxRes = await fetchWithTimeout(
                fetchFn,
                ajaxUrl,
                {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    Accept: "application/json",
                  },
                  body: JSON.stringify([
                    {
                      index: 0,
                      methodname,
                      args: {
                        timesortfrom: nowSec - 7 * 86400,
                        timesortto: nowSec + 30 * 86400,
                        limitnum: 50,
                        limittononsuspendedevents: true,
                      },
                    },
                  ]),
                },
                timeoutMs,
              );

              if (!ajaxRes || !ajaxRes.ok) {
                summary.lmsStatus = "ERROR";
              } else {
                const json =
                  typeof ajaxRes.json === "function" ? await ajaxRes.json() : null;
                if (lmsParser.isMoodleAjaxAuthError(json)) {
                  summary.lmsStatus = "REQUIRE_LOGIN";
                } else {
                  summary.lmsStatus = "OK";
                  const events = Array.isArray(json?.[0]?.data?.events)
                    ? json[0].data.events
                    : [];
                  const stored = await storageGet(localArea, [
                    STORAGE_KEYS.SENT_LMS_KEYS,
                  ]);
                  const sentMap = stored[STORAGE_KEYS.SENT_LMS_KEYS] || {};
                  const evalRes = notifyDiff.evaluateLmsDeadlineReminders(
                    events,
                    sentMap,
                    nowSec,
                    settings.lmsRemindHours,
                  );
                  await storageSet(localArea, {
                    [STORAGE_KEYS.SENT_LMS_KEYS]: evalRes.nextSentKeys,
                  });
                  if (evalRes.notifications.length > 0) {
                    pendingAlerts.push(...evalRes.notifications);
                  }
                }
              }
            }
          }
        } catch (err) {
          summary.lmsStatus = "ERROR";
        }
      }

      // -----------------------------------------------------------------------
      // 4. FIRE NOTIFICATIONS & RECORD HISTORY
      // -----------------------------------------------------------------------
      const emitted = [];
      if (pendingAlerts.length > 0) {
        const iconUrl = await resolveNotificationIconUrl(chromeApi);
        for (let i = 0; i < pendingAlerts.length; i++) {
          const alert = pendingAlerts[i];
          const notifId = `iuh_notify_${nowMs}_${i}_${Math.random().toString(36).slice(2, 7)}`;
          await createNotification(chromeApi?.notifications, notifId, {
            type: "basic",
            iconUrl,
            title: String(alert.title || "IUH Dashboard"),
            message: String(alert.message || ""),
            priority: 2,
          });
          emitted.push({
            ...alert,
            notifId,
            createdAt: nowMs,
          });
        }
        await appendNotifyHistory(chromeApi, emitted, nowMs);
      }

      summary.emittedCount = emitted.length;
      await storageSet(localArea, {
        [STORAGE_KEYS.LAST_CHECK_AT]: nowMs,
        [STORAGE_KEYS.LAST_CHECK_SUMMARY]: summary,
      });

      return {
        skipped: false,
        summary,
        notifications: emitted,
      };
    } finally {
      isCheckRunning = false;
    }
  }

  async function ensureSmartNotifyAlarm(options = {}) {
    const chromeApi = options.chrome || root?.chrome;
    const alarmsApi = chromeApi?.alarms;
    if (!alarmsApi) return { active: false };

    const settings =
      options.settings || (await getNotifySettings(chromeApi, options.notifyDiff));

    if (settings.enabled === false) {
      await alarmsClear(alarmsApi, SMART_NOTIFY_ALARM_NAME);
      return { active: false };
    }

    const periodInMinutes = Math.max(1, Number(settings.intervalMinutes || 30));
    const existing = await alarmsGet(alarmsApi, SMART_NOTIFY_ALARM_NAME);

    if (
      !existing ||
      options.recreate === true ||
      Number(existing.periodInMinutes) !== periodInMinutes
    ) {
      await alarmsCreate(alarmsApi, SMART_NOTIFY_ALARM_NAME, {
        periodInMinutes,
      });
    }

    return { active: true, periodInMinutes };
  }

  async function handleNotificationClick(notificationId, options = {}) {
    const chromeApi = options.chrome || root?.chrome;
    if (!notificationId || !chromeApi) return null;

    const localArea = chromeApi.storage?.local;
    const data = await storageGet(localArea, [
      STORAGE_KEYS.CLICK_URLS,
      STORAGE_KEYS.HISTORY,
    ]);
    const clickMap = data[STORAGE_KEYS.CLICK_URLS] || {};
    let targetUrl = clickMap[notificationId];

    if (!targetUrl && Array.isArray(data[STORAGE_KEYS.HISTORY])) {
      const hit = data[STORAGE_KEYS.HISTORY].find((h) => h.id === notificationId);
      if (hit && hit.url) targetUrl = hit.url;
    }

    if (!targetUrl) {
      targetUrl = chromeApi.runtime?.getURL
        ? chromeApi.runtime.getURL("src/dashboard/portal.html")
        : "src/dashboard/portal.html";
    } else if (!/^https?:\/\//i.test(targetUrl) && !targetUrl.startsWith("chrome-extension://")) {
      targetUrl = chromeApi.runtime?.getURL
        ? chromeApi.runtime.getURL(targetUrl)
        : targetUrl;
    }

    if (chromeApi.tabs && typeof chromeApi.tabs.create === "function") {
      try {
        chromeApi.tabs.create({ url: targetUrl });
      } catch (_) {}
    }

    if (chromeApi.notifications && typeof chromeApi.notifications.clear === "function") {
      try {
        chromeApi.notifications.clear(notificationId, () => {});
      } catch (_) {}
    }

    return targetUrl;
  }

  return {
    SMART_NOTIFY_ALARM_NAME,
    STORAGE_KEYS,
    INTER_REQUEST_DELAY_MS,
    FETCH_TIMEOUT_MS,
    HISTORY_MAX_ITEMS,
    getNotifySettings,
    resolveNotificationIconUrl,
    appendNotifyHistory,
    runSmartNotifyCheck,
    ensureSmartNotifyAlarm,
    handleNotificationClick,
  };
});
