/**
 * ACE Daily Portal -- the shared UI core.
 *
 * One script renders the whole portal into any root element. It runs in two places:
 *
 *   - a normal browser (src/ui/app/index.html), talking to the companion server over HTTP;
 *   - inside Assetto Corsa EVO (src/ui/ingame/dailyportal.js via the ACE UI App Loader),
 *     through a file bridge: the game's Coherent Gameface engine has no network access
 *     from a page (no WebSockets, XHR only reaches local files), see src/server/bridge.ts.
 *
 * Layout ("race control"):
 *
 *   top bar      brand, view switch (UP NEXT / BY SERIES), clock, server, account
 *   hero         your next race with a big countdown, or the best race to jump into
 *   filters      ALL / OPEN / MY RACES, car classes
 *   list         UP NEXT: every race in time order, grouped (now, 30 min, 2 h, later)
 *                BY SERIES: one card per series with its start times as chips
 *   detail       the selected race: start, countdown, drivers, the registration
 *                window drawn as a bar, the one action, the series' other times.
 *                A side panel when there is room, a sheet when there is not.
 *
 * Gameface is not a browser, so this file and portal.css keep to what it supports:
 * flexbox only (no grid, no `gap`), no `inline-block`, no `:disabled`, no list styles,
 * no `text-transform` (labels are written in capitals), no `Intl` (times are formatted
 * by hand) and no `overflow: auto` scrolling (the host passes a scroller in). Style
 * follows the App Loader's conventions: function expressions only, no classes, no `this`.
 */
(function () {
    "use strict";

    const MINUTE = 60000;
    const HOUR = 60 * MINUTE;
    const EVENTS_REFRESH_MS = 60000;
    const AUTH_REFRESH_MS = 30000;
    const TICK_MS = 1000;
    const TOAST_MS = 3800;
    const FORM_TTL_MS = 60000;    // eligible cars change slowly; a prefetch this fresh is reused
    const PAD_POLL_MS = 80;       // controller polling while the portal is visible
    const PAD_REPEAT_DELAY_MS = 380;
    const PAD_REPEAT_RATE_MS = 120;
    const PAD_DEADZONE = 0.55;
    const WIDE_REM = 66;          // below this the detail panel becomes a sheet
    const POPULAR_MIN_DRIVERS = 3;
    const MAX_PIPS = 20;
    const PREFS_KEY = "dailyportal.prefs";

    const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
    const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];

    /** Accent per car class; anything unknown gets a stable colour from its name. */
    const CLASS_TONES = {
        gt3: "red",
        gt4: "violet",
        gt2: "orange",
        roadster: "amber",
        mazdamx5cup: "amber",
        porschecup: "cyan",
        touring: "blue",
        tcr: "blue",
        hypercar: "cyan",
        lmp: "cyan",
        formula: "green",
        road: "slate",
        roadcars: "green"
    };
    const FALLBACK_TONES = ["red", "amber", "blue", "violet", "green", "cyan", "orange"];

    // ------------------------------------------------------------------ helpers

    const pad2 = function (n) {
        return n < 10 ? "0" + n : String(n);
    };

    const esc = function (value) {
        return String(value === undefined || value === null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    };

    const upper = function (value) {
        return String(value === undefined || value === null ? "" : value).toUpperCase();
    };

    /** A session length as acevo.gg writes it: "20 MIN", "3 LAPS", "1 LAP". */
    const sessionText = function (length) {
        const unit = length.unit === "laps" ? (length.value === 1 ? "LAP" : "LAPS") : "MIN";
        return length.value + " " + unit;
    };

    /** 2809 -> "2,809" (no Intl in Gameface). */
    const thousands = function (value) {
        return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    };

    /**
     * One line of parts (already escaped HTML) for a `.dp-line` container. Gameface puts text
     * that sits beside an inline tag on lines of its own, so a line that needs a tag (a live
     * countdown, a dimmed separator) is a flex row of spans, never text mixed with tags.
     */
    const lineHtml = function (parts, sep) {
        return parts.filter(Boolean).map(function (part) { return "<span>" + part + "</span>"; })
            .join('<span class="dp-mid">' + (sep || "&middot;") + "</span>");
    };

    const clockText = function (time) {
        const d = new Date(time);
        return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    };

    const startOfDay = function (time) {
        const d = new Date(time);
        d.setHours(0, 0, 0, 0);
        return d.getTime();
    };

    const dayDiff = function (time, now) {
        return Math.round((startOfDay(time) - startOfDay(now)) / (24 * HOUR));
    };

    const dayText = function (time, now) {
        const diff = dayDiff(time, now);
        if (diff === 0) {
            return "TODAY";
        }
        if (diff === 1) {
            return "TOMORROW";
        }
        const d = new Date(time);
        return DAYS[d.getDay()] + " " + d.getDate();
    };

    /** "IN 23 MIN", "IN 1 H 05" */
    const relativeText = function (ms) {
        if (ms <= 0) {
            return "NOW";
        }
        const minutes = Math.ceil(ms / MINUTE);
        if (minutes < 60) {
            return "IN " + minutes + " MIN";
        }
        return "IN " + Math.floor(minutes / 60) + " H " + pad2(minutes % 60);
    };

    /** "05:12" or "1:05:12" -- the big countdowns. */
    const countdownText = function (ms) {
        const total = Math.max(0, Math.floor(ms / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const sec = total % 60;
        return (h > 0 ? h + ":" + pad2(m) : pad2(m)) + ":" + pad2(sec);
    };

    const driversText = function (count) {
        const n = count || 0;
        return n === 0 ? "NO DRIVERS YET" : n === 1 ? "1 DRIVER" : n + " DRIVERS";
    };

    const toneFor = function (carClass) {
        const key = String(carClass || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        if (CLASS_TONES[key]) {
            return CLASS_TONES[key];
        }
        let h = 0;
        for (let i = 0; i < key.length; i++) {
            h = (h * 31 + key.charCodeAt(i)) % 997;
        }
        return FALLBACK_TONES[h % FALLBACK_TONES.length];
    };

    const timeOf = function (iso) {
        const t = Date.parse(iso);
        return isNaN(t) ? 0 : t;
    };

    const isMine = function (race) {
        return race.status === "registered";
    };

    const trackText = function (race) {
        return race.trackLayout ? race.track + " " + race.trackLayout : race.track;
    };

    /**
     * What a race is right now, from the clock rather than only from the last fetch, so
     * a race whose registration closed a minute ago does not still offer "Register".
     */
    const phaseOf = function (race, now) {
        const start = timeOf(race.startTime);
        // Without a known duration the server's own status says when a race is over.
        const end = race.durationMinutes ? start + race.durationMinutes * MINUTE : Infinity;
        if (race.status === "finished" || (start && now >= end)) {
            return "finished";
        }
        if (race.status === "in_progress" || (start && now >= start)) {
            return "live";
        }
        if (isMine(race)) {
            return "registered";
        }
        const closes = timeOf(race.registrationCloses);
        if (race.status === "closed" || (closes && now >= closes)) {
            return "closed";
        }
        const opens = timeOf(race.registrationOpens);
        if (race.status === "scheduled" && !(opens && now >= opens)) {
            return "scheduled";
        }
        return "open";
    };

    /** Withdrawal closes when the grid locks (30 seconds before the start on acevo.gg). */
    const canWithdraw = function (race, now) {
        const closes = timeOf(race.registrationCloses);
        return !closes || now < closes;
    };

    /** The timeline group a race belongs to. */
    const bucketOf = function (race, now) {
        const start = timeOf(race.startTime);
        if (now >= start) {
            return { key: "live", label: "RACING NOW", order: 0 };
        }
        if (start - now <= 30 * MINUTE) {
            return { key: "soon", label: "NEXT 30 MINUTES", order: 1 };
        }
        if (start - now <= 2 * HOUR) {
            return { key: "next", label: "NEXT 2 HOURS", order: 2 };
        }
        const diff = dayDiff(start, now);
        if (diff === 0) {
            return { key: "today", label: "LATER TODAY", order: 3 };
        }
        return { key: "d" + diff, label: dayText(start, now), order: 3 + diff };
    };

    const loadPrefs = function () {
        try {
            return JSON.parse(window.localStorage.getItem(PREFS_KEY) || "{}") || {};
        } catch (e) {
            return {};
        }
    };

    const savePrefs = function (prefs) {
        try {
            window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
        } catch (e) {
            // storage full or unavailable: preferences are a nicety
        }
    };

    // ------------------------------------------------------------- transports

    const parseResponse = function (body) {
        if (!body || typeof body !== "object") {
            throw new Error("Empty response from the companion server");
        }
        if (body.success === false) {
            const err = new Error(body.error || "Request failed");
            if (body.stale) {
                err.stale = true;
            }
            throw err;
        }
        return body;
    };

    /** Plain HTTP, for the browser. */
    const httpTransport = function (base) {
        return {
            name: "http",
            request: function (method, path, body) {
                const options = { method: method };
                if (body !== undefined) {
                    options.headers = { "Content-Type": "application/json" };
                    options.body = JSON.stringify(body);
                }
                return fetch(base + path, options).then(function (res) {
                    return res.json().catch(function () {
                        throw new Error("HTTP " + res.status);
                    });
                }).then(parseResponse);
            },
            onStatus: function () {
                return function () {};
            },
            close: function () {}
        };
    };

    // ------------------------------------------------------------------ markup

    const SHELL = [
        '<div class="dp-shell">',
        '  <header class="dp-top">',
        '    <div class="dp-brand">',
        '      <div class="dp-brand-mark"><span></span><span></span><span></span></div>',
        '      <div class="dp-brand-text">',
        '        <div class="dp-brand-title">DAILY PORTAL</div>',
        '        <div class="dp-brand-sub">ACEVO.GG DAILY RACING</div>',
        "      </div>",
        "    </div>",
        '    <div class="dp-views" data-ref="views"></div>',
        '    <div class="dp-top-right">',
        '      <div class="dp-clock" data-ref="clock">--:--</div>',
        '      <div class="dp-conn" data-ref="conn"><span class="dp-dot"></span><span data-ref="connText">CONNECTING</span></div>',
        '      <div class="dp-ratings" data-ref="ratings"></div>',
        '      <button class="dp-account" data-ref="account" data-action="auth"></button>',
        '      <button class="dp-icon" data-action="refresh" data-ref="refreshBtn">REFRESH</button>',
        '      <button class="dp-icon dp-icon--close dp-only-game" data-action="close">CLOSE</button>',
        "    </div>",
        "  </header>",
        '  <div class="dp-body">',
        '    <div class="dp-main">',
        '      <section class="dp-hero" data-ref="hero"></section>',
        '      <nav class="dp-filters" data-ref="filters"></nav>',
        '      <div class="dp-scroll-wrap">',
        '        <div class="dp-scroll" data-ref="scroll">',
        '          <div class="dp-banner" data-ref="banner"></div>',
        '          <div class="dp-list" data-ref="list"></div>',
        "        </div>",
        '        <div class="dp-track" data-ref="track"><div class="dp-thumb" data-ref="thumb"></div></div>',
        "      </div>",
        "    </div>",
        '    <aside class="dp-side" data-ref="side"></aside>',
        "  </div>",
        '  <footer class="dp-foot">',
        '    <span data-ref="source">&nbsp;</span>',
        '    <span class="dp-foot-keys" data-ref="keys"></span>',
        '    <button class="dp-foot-diag" data-action="diagnostics" title="Copy a support report to paste into a GitHub issue">DIAGNOSTICS</button>',
        '    <span class="dp-foot-update" data-ref="update">&nbsp;</span>',
        '    <span data-ref="updated">&nbsp;</span>',
        "  </footer>",
        '  <div class="dp-modal" data-ref="modal"><div class="dp-modal-backdrop" data-action="modal-cancel"></div><div class="dp-modal-box" data-ref="modalBox"></div></div>',
        '  <div class="dp-toasts" data-ref="toasts"></div>',
        '  <div class="dp-rem-probe" data-ref="remProbe"></div>',
        "</div>"
    ].join("\n");

    // ---------------------------------------------------------------- mounting

    /**
     * Render the portal into `root`.
     *
     * options:
     *   transport  { name, request(method, path, body) -> Promise, onStatus?, retry?, cheapReads? }
     *              httpTransport(...) in the browser; the file bridge in game (required)
     *   env        "browser" | "game"                           (default "browser")
     *   scroller   function ({ body, track, thumb }) -> { sync, detach } | null
     *   onClose    called by the close button (game only)
     *   onNext     function ({ series, start, serverOpen } | null): the player's next booked race
     *   joinServer function ("join:ip:port|password") -> { ok, reason? } (or a Promise of it):
     *              take the player to that server; not ok = fall back to the clipboard
     *   log        function (text)
     *
     * Returns { refresh, destroy, visible(on) }.
     */
    const mount = function (root, options) {
        const opts = options || {};
        const env = opts.env || "browser";
        const transport = opts.transport;
        const log = opts.log || function () {};
        const prefs = loadPrefs();

        const s = {
            races: [],
            auth: { authenticated: false },
            warning: "",
            updatedAt: 0,
            update: null,
            loading: true,
            loadError: "",
            loadStale: false,
            conn: transport.name === "http" ? "online" : "connecting",
            view: prefs.view === "series" ? "series" : prefs.view === "results" ? "results" : "timeline",
            filter: prefs.filter || "all",
            classFilter: prefs.classFilter || "",
            selectedId: null,
            sheetOpen: false,
            wide: true,
            busy: {},
            modal: null,
            forms: {},
            padIndex: 0,
            padActive: false,
            padDown: { up: false, down: false, left: false, right: false },
            padNext: { up: 0, down: 0, left: 0, right: 0 },
            padConfirm: false,
            padBack: false,
            padSeen: false,
            padUsed: false,
            padClicking: false,
            timers: [],
            destroyed: false,
            visible: true,
            scroller: null,
            unsubscribe: null,
            listeners: [],
            dataKey: "",
            changed: false,
            authKnown: false,
            ticks: 0,
            // MY RESULTS: the history list, plus one cached classification/standings per race.
            results: [],
            resultsPage: 0,
            resultsNextPage: null,
            resultsLoaded: false,
            resultsLoading: false,
            resultsError: "",
            selectedResultId: null,
            classification: {},
            standings: {},
            showStandings: false
        };

        root.innerHTML = SHELL;
        const shell = root.querySelector(".dp-shell");
        let shellBase = "dp-shell dp-env-" + env;
        shell.className = shellBase;

        const refs = {};
        Array.prototype.forEach.call(root.querySelectorAll("[data-ref]"), function (el) {
            refs[el.getAttribute("data-ref")] = el;
        });

        const listen = function (target, type, fn) {
            target.addEventListener(type, fn);
            s.listeners.push(function () {
                target.removeEventListener(type, fn);
            });
        };

        const remember = function () {
            savePrefs({ view: s.view, filter: s.filter, classFilter: s.classFilter });
        };

        const authed = function () {
            return Boolean(s.auth && s.auth.authenticated);
        };

        // ---------------------------------------------------------- requests

        const api = function (method, path, body) {
            return transport.request(method, path, body);
        };

        const toast = function (message, tone) {
            const el = document.createElement("div");
            el.className = "dp-toast dp-toast--" + (tone || "info");
            el.innerHTML = '<span class="dp-toast-mark"></span><span>' + esc(message) + "</span>";
            refs.toasts.appendChild(el);
            setTimeout(function () {
                el.className += " is-shown";
            }, 20);
            setTimeout(function () {
                if (el.parentNode) {
                    el.parentNode.removeChild(el);
                }
            }, TOAST_MS);
        };

        const loadAuth = function () {
            return api("GET", "/auth/status").then(function (res) {
                const was = authed();
                const wasExpired = Boolean(s.auth && s.auth.expired);
                const wasSignIn = JSON.stringify((s.auth && s.auth.signIn) || null);
                s.auth = res.data || { authenticated: false };
                const signInChanged = JSON.stringify(s.auth.signIn || null) !== wasSignIn;
                const now = authed();
                renderTop();

                if (now && !was && s.authKnown) {
                    // Signed in elsewhere (the sign-in window): pick it up without a click.
                    toast("Connected to acevo.gg" + (s.auth.username ? " as " + s.auth.username : ""), "success");
                    if (s.modal && s.modal.kind === "login") {
                        closeModal();
                    }
                    loadEvents();
                } else if (!now && was && s.authKnown) {
                    loadEvents(true);
                } else if (s.modal && s.modal.kind === "login" && (now !== was || Boolean(s.auth.expired) !== wasExpired || signInChanged)) {
                    renderLogin();
                }
                if (now !== was) {
                    // Results belong to one account: drop them on sign-in or sign-out.
                    s.results = [];
                    s.resultsPage = 0;
                    s.resultsNextPage = null;
                    s.resultsLoaded = false;
                    s.selectedResultId = null;
                    s.classification = {};
                    s.standings = {};
                    s.showStandings = false;
                    if (s.view === "results") {
                        ensureResults();
                        renderAll();
                    } else {
                        renderDetail(Date.now());
                    }
                    renderFoot();
                }
                s.authKnown = true;
            }).catch(function (e) {
                log("auth status failed: " + e.message);
            });
        };

        const loadEvents = function (quiet) {
            if (!quiet && s.races.length === 0) {
                s.loading = true;
                renderList(Date.now());
            }
            if (!quiet) {
                refs.refreshBtn.className = "dp-icon is-spinning";
            }
            return api("GET", "/api/daily-races").then(function (res) {
                const races = Array.isArray(res.data) ? res.data : [];
                const key = JSON.stringify([races, res.warning, res.stale]);
                s.changed = key !== s.dataKey || Boolean(s.loadError);
                s.dataKey = key;
                s.races = races;
                s.warning = res.warning || "";
                s.loadStale = Boolean(res.stale);
                s.loadError = "";
                s.updatedAt = res.at || Date.now();
            }).catch(function (e) {
                s.changed = s.loadError !== e.message;
                s.loadError = e.message;
                s.loadStale = Boolean(e.stale);
                log("events failed: " + e.message);
            }).then(function () {
                const first = s.loading;
                s.loading = false;
                refs.refreshBtn.className = "dp-icon";
                // Frequent polls usually bring the same data: leave the DOM (and hover,
                // scroll position) alone unless something actually changed.
                if (first || s.changed || !quiet) {
                    // A race-list refresh must not rebuild the results list (and lose its
                    // scroll position) while the player is reading their history.
                    if (s.view === "results" && !first) {
                        renderTop();
                        renderFoot();
                    } else {
                        renderAll();
                    }
                } else {
                    renderFoot();
                }
            });
        };

        const loadUpdate = function () {
            // Optional: GitHub may be unreachable, rate-limited or have no release yet.
            return api("GET", "/api/update").then(function (res) {
                s.update = res.data && res.data.available ? res.data : null;
                renderFoot();
            }).catch(function () {
                // stay quiet; the footer simply keeps no update badge
            });
        };

        // One sanitized text file for a GitHub issue. The companion writes it next to the
        // session and (in game, where the page has no clipboard) copies it on this PC.
        const copyDiagnostics = function () {
            toast("Preparing diagnostics...", "info");
            return api("POST", "/api/diagnostics/copy").then(function (res) {
                const data = (res && res.data) || {};
                if (data.copied) {
                    toast("Diagnostics copied. Paste it into a new GitHub issue.", "success");
                } else {
                    toast("Diagnostics saved to " + data.file + ". Attach it to a GitHub issue.", "info");
                }
            }).catch(function (e) {
                toast("Could not prepare diagnostics: " + e.message, "error");
            });
        };

        const refresh = function () {
            if (transport.retry) {
                transport.retry();
            }
            const jobs = [loadAuth(), loadEvents(), loadUpdate()];
            if (s.view === "results" && s.resultsLoaded) {
                jobs.push(loadResults(s.resultsPage || 1));
            }
            return Promise.all(jobs);
        };

        const setBusy = function (id, on) {
            if (on) {
                s.busy[id] = true;
            } else {
                delete s.busy[id];
            }
            renderAll();
        };

        const register = function (race, carId) {
            setBusy(race.id, true);
            return api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/register", carId ? { carId: carId } : undefined)
                .then(function () {
                    delete s.forms[race.id];
                    toast("You're on the grid: " + race.series + " at " + clockText(timeOf(race.startTime)), "success");
                    return loadEvents(true);
                })
                .catch(function (e) {
                    toast(e.message, "error");
                })
                .then(function () {
                    setBusy(race.id, false);
                });
        };

        const withdraw = function (race) {
            setBusy(race.id, true);
            return api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/withdraw")
                .then(function () {
                    delete s.forms[race.id];
                    toast("Withdrew from " + race.series + " at " + clockText(timeOf(race.startTime)), "info");
                    return loadEvents(true);
                })
                .catch(function (e) {
                    toast(e.message, "error");
                })
                .then(function () {
                    setBusy(race.id, false);
                });
        };

        // ------------------------------------------------------------ derived

        const findRace = function (id) {
            return s.races.filter(function (r) { return r.id === id; })[0];
        };

        const upcoming = function (now) {
            return s.races.filter(function (r) {
                return phaseOf(r, now) !== "finished";
            }).sort(function (a, b) {
                return timeOf(a.startTime) - timeOf(b.startTime);
            });
        };

        const passesFilters = function (race, now) {
            const phase = phaseOf(race, now);
            if (s.filter === "open" && phase !== "open") {
                return false;
            }
            if (s.filter === "mine" && !isMine(race)) {
                return false;
            }
            if (s.classFilter && race.carClass !== s.classFilter) {
                return false;
            }
            return true;
        };

        const myNext = function (now) {
            return upcoming(now).filter(function (r) {
                return isMine(r) || (phaseOf(r, now) === "live" && r.registeredSplit);
            })[0];
        };

        /** The race worth suggesting: soonest open race, preferring one with drivers. */
        const suggestion = function (now) {
            const open = upcoming(now).filter(function (r) {
                return phaseOf(r, now) === "open" && timeOf(r.registrationCloses || r.startTime) - now > MINUTE;
            });
            const soon = open.filter(function (r) {
                return timeOf(r.startTime) - now <= 45 * MINUTE;
            });
            const busy = soon.slice().sort(function (a, b) {
                return (b.registeredCount || 0) - (a.registeredCount || 0);
            })[0];
            return (busy && busy.registeredCount ? busy : open[0]) || null;
        };

        const popularId = function (now) {
            let best = null;
            upcoming(now).forEach(function (r) {
                if (phaseOf(r, now) !== "open" && !isMine(r)) {
                    return;
                }
                if ((r.registeredCount || 0) >= POPULAR_MIN_DRIVERS && (!best || r.registeredCount > best.registeredCount)) {
                    best = r;
                }
            });
            return best ? best.id : null;
        };

        /** The race the detail panel shows: the selection, else your next, else the suggestion. */
        const detailRace = function (now) {
            const picked = s.selectedId && findRace(s.selectedId);
            if (picked && phaseOf(picked, now) !== "finished") {
                return picked;
            }
            return myNext(now) || suggestion(now) || upcoming(now)[0] || null;
        };

        // ------------------------------------------------------------- results

        const findResult = function (id) {
            return s.results.filter(function (r) { return r.id === id; })[0];
        };

        const resultTone = function (position) {
            return position === 1 ? "gold" : position === 2 ? "silver" : position === 3 ? "bronze" : "slate";
        };

        const resultLabel = function (result) {
            return result.positionText ? upper(result.positionText) : "FINISHED";
        };

        const resultWhen = function (result) {
            const t = timeOf(result.date);
            return t ? dayText(t, Date.now()) + " " + clockText(t) : "";
        };

        const monthText = function (iso) {
            const d = new Date(iso);
            if (isNaN(d.getTime())) {
                return "RESULTS";
            }
            return MONTHS[d.getMonth()] + " " + d.getFullYear();
        };

        const resultStats = function () {
            let wins = 0;
            let podiums = 0;
            let best = 0;
            let counted = 0;
            s.results.forEach(function (r) {
                if (!r.position) {
                    return;
                }
                counted++;
                if (r.position === 1) {
                    wins++;
                }
                if (r.position <= 3) {
                    podiums++;
                }
                if (!best || r.position < best) {
                    best = r.position;
                }
            });
            return { counted: counted, wins: wins, podiums: podiums, best: best };
        };

        const ensureResults = function () {
            if (!authed() || s.resultsLoaded || s.resultsLoading) {
                return;
            }
            loadResults(1);
        };

        const loadResults = function (page, append) {
            if (s.resultsLoading) {
                return Promise.resolve();
            }
            if (!append) {
                s.resultsLoaded = true;
            }
            s.resultsLoading = true;
            s.resultsError = "";
            renderResultsView();
            return api("GET", "/api/results?page=" + encodeURIComponent(page)).then(function (res) {
                const data = res.data || {};
                const incoming = Array.isArray(data.results) ? data.results : [];
                const merged = append ? s.results.slice() : [];
                const known = {};
                merged.forEach(function (r) { known[r.id] = true; });
                incoming.forEach(function (r) {
                    if (!known[r.id]) {
                        known[r.id] = true;
                        merged.push(r);
                    }
                });
                s.results = merged;
                s.resultsPage = data.page || page;
                s.resultsNextPage = data.nextPage || null;
            }).catch(function (e) {
                s.resultsError = e.message;
                if (s.results.length === 0) {
                    s.resultsLoaded = false; // let the next view switch or refresh retry
                }
            }).then(function () {
                s.resultsLoading = false;
                renderResultsView();
            });
        };

        const openResult = function (id) {
            s.selectedResultId = id;
            s.showStandings = false;
            if (!s.wide) {
                s.sheetOpen = true;
            }
            if (!s.classification[id]) {
                loadClassification(id);
            } else {
                renderResultsView();
            }
        };

        const loadClassification = function (id) {
            const result = findResult(id);
            if (!result || !result.eventId || !result.raceId || !result.classId) {
                s.classification[id] = { status: "error", error: "The classification is not available for this race." };
                renderResultsView();
                return;
            }
            s.classification[id] = { status: "loading" };
            renderResultsView();
            const path = "/api/results/race?event=" + encodeURIComponent(result.eventId) +
                "&race=" + encodeURIComponent(result.raceId) +
                "&class=" + encodeURIComponent(result.classId);
            api("GET", path).then(function (res) {
                s.classification[id] = { status: "ready", data: res.data || {} };
            }).catch(function (e) {
                s.classification[id] = { status: "error", error: e.message };
            }).then(function () {
                renderResultsView();
            });
        };

        const loadStandings = function (id) {
            const result = findResult(id);
            if (!result || !result.eventId || !result.classId) {
                s.standings[id] = { status: "error", error: "The standings are not available for this race." };
                renderResultsView();
                return;
            }
            if (s.standings[id] && s.standings[id].status === "ready") {
                s.showStandings = true;
                renderResultsView();
                return;
            }
            s.showStandings = true;
            s.standings[id] = { status: "loading" };
            renderResultsView();
            const path = "/api/results/standings?event=" + encodeURIComponent(result.eventId) +
                "&class=" + encodeURIComponent(result.classId);
            api("GET", path).then(function (res) {
                s.standings[id] = { status: "ready", data: res.data || {} };
            }).catch(function (e) {
                s.standings[id] = { status: "error", error: e.message };
            }).then(function () {
                renderResultsView();
            });
        };

        const ownDriverName = function (id) {
            const result = findResult(id);
            const classification = s.classification[id];
            if (!result || !classification || classification.status !== "ready") {
                return "";
            }
            const rows = (classification.data && classification.data.rows) || [];
            for (let i = 0; i < rows.length; i++) {
                if (rows[i].position === result.position) {
                    return rows[i].driver;
                }
            }
            return "";
        };

        // ------------------------------------------------------------ modals

        const closeModal = function () {
            s.modal = null;
            s.padIndex = 0;
            refs.modal.className = "dp-modal";
            refs.modalBox.innerHTML = "";
        };

        const showModal = function (modal, html) {
            s.modal = modal;
            s.padIndex = 0;
            // A controller player gets the ring as soon as the dialog opens.
            s.padActive = s.padUsed;
            refs.modalBox.innerHTML = html;
            refs.modal.className = "dp-modal is-open dp-modal--" + modal.kind;
        };

        const raceHeader = function (race) {
            const start = timeOf(race.startTime);
            return '<div class="dp-sheet-race dp-tone-' + toneFor(race.carClass) + '">' +
                '<div class="dp-sheet-race-bar"></div>' +
                "<div>" +
                '<div class="dp-sheet-race-title">' + esc(race.series) + "</div>" +
                '<div class="dp-sheet-race-sub">' + esc(upper(trackText(race))) + " &middot; " + dayText(start, Date.now()) + " " + clockText(start) + "</div>" +
                "</div></div>";
        };

        /** Warm the register form while the player is still reading the race detail. */
        const prefetchForm = function (race) {
            if (!authed() || phaseOf(race, Date.now()) !== "open") {
                return;
            }
            const hit = s.forms[race.id];
            if (hit && Date.now() - hit.at < FORM_TTL_MS) {
                return;
            }
            const entry = { at: Date.now(), promise: null };
            entry.promise = api("GET", "/api/daily-races/" + encodeURIComponent(race.id) + "/register-form").then(function (res) {
                return res.data || null;
            });
            // A failed prefetch is not an error the player needs yet: opening the modal
            // asks again and shows the message there.
            entry.promise.catch(function () {
                if (s.forms[race.id] === entry) {
                    delete s.forms[race.id];
                }
            });
            s.forms[race.id] = entry;
        };

        const openRegister = function (race) {
            if (!authed()) {
                openLogin();
                return;
            }
            showModal({ kind: "car", race: race, cars: null, carId: "" },
                '<div class="dp-modal-kicker">REGISTER</div>' + raceHeader(race) +
                '<div class="dp-modal-fine">Looking up eligible cars&hellip;</div>' +
                '<div class="dp-skeleton-lines"><div></div><div></div><div></div></div>');

            // The detail panel already asked for this while the player was reading it, so
            // the usual case is a resolved promise and no visible wait.
            const cached = s.forms[race.id];
            const request = cached && Date.now() - cached.at < FORM_TTL_MS
                ? cached.promise
                : api("GET", "/api/daily-races/" + encodeURIComponent(race.id) + "/register-form").then(function (res) {
                    return res.data || null;
                });

            request.then(function (data) {
                if (!s.modal || s.modal.race !== race) {
                    return;
                }
                const cars = (data && data.cars) || [];
                if (cars.length === 0) {
                    closeModal();
                    toast("No eligible cars for this race", "error");
                    return;
                }
                // Even with one car, the player confirms: registering is never a side effect.
                s.modal.cars = cars;
                s.modal.carId = data.selectedCarId || cars[0].id;
                renderCarModal();
            }).catch(function (e) {
                closeModal();
                toast(e.message, "error");
            });
        };

        const renderCarModal = function () {
            const m = s.modal;
            const list = m.cars.map(function (car) {
                const on = car.id === m.carId;
                return '<button class="dp-car' + (on ? " is-selected" : "") + '" data-action="pick-car" data-id="' + esc(car.id) + '">' +
                    '<span class="dp-car-radio"></span><span class="dp-car-name">' + esc(car.name) + "</span></button>";
            }).join("");

            refs.modalBox.innerHTML =
                '<div class="dp-modal-kicker">' + (m.cars.length === 1 ? "CONFIRM REGISTRATION" : "CHOOSE YOUR CAR") + "</div>" + raceHeader(m.race) +
                '<div class="dp-car-list">' + list + "</div>" +
                '<div class="dp-modal-actions">' +
                '<button class="dp-btn dp-btn--ghost" data-action="modal-cancel">CANCEL</button>' +
                '<button class="dp-btn dp-btn--go" data-action="confirm-register">REGISTER</button>' +
                "</div>";
            if (s.padActive) {
                paintPad();
            }
        };

        const openWithdraw = function (race) {
            showModal({ kind: "withdraw", race: race },
                '<div class="dp-modal-kicker">WITHDRAW?</div>' + raceHeader(race) +
                '<p class="dp-modal-text">Your grid slot is released. You can register again for as long as registration is open.</p>' +
                '<div class="dp-modal-actions">' +
                '<button class="dp-btn dp-btn--ghost" data-action="modal-cancel">KEEP MY SPOT</button>' +
                '<button class="dp-btn dp-btn--danger" data-action="confirm-withdraw">WITHDRAW</button>' +
                "</div>");
        };

        const renderLogin = function () {
            const expired = !authed() && s.auth && s.auth.expired;
            const opened = s.modal && s.modal.opened;
            let body;
            let actions;
            let kicker;

            if (authed()) {
                kicker = "ACEVO.GG ACCOUNT";
                body = '<div class="dp-login-state dp-login-state--ok"><span class="dp-login-icon"></span><div>' +
                    "<b>Connected" + (s.auth.username ? " as " + esc(s.auth.username) : "") + "</b>" +
                    "<p>You can register and withdraw from here. Your session stays on this PC and is only sent to acevo.gg.</p></div></div>";
                actions = '<button class="dp-btn dp-btn--ghost" data-action="sign-out">SIGN OUT</button>' +
                    '<button class="dp-btn dp-btn--go" data-action="modal-cancel">DONE</button>';
            } else {
                const signIn = (s.auth && s.auth.signIn) || {};
                const waiting = signIn.state === "opening" || signIn.state === "waiting";
                kicker = expired ? "SIGN-IN EXPIRED" : "SIGN IN TO REGISTER";
                body = '<h3 class="dp-login-title">' + (expired ? "Sign in again to keep racing" : "One click, with your Steam account") + "</h3>" +
                    '<div class="dp-login-steps">' +
                    '<div class="dp-login-step' + (waiting ? " is-done" : " is-current") + '"><b>1</b><span>A sign-in window opens' + (env === "game" ? " on your desktop (Alt+Tab)" : "") + "</span></div>" +
                    '<div class="dp-login-step' + (waiting ? " is-current" : "") + '"><b>2</b><span>Sign in on Steam\'s own page</span></div>' +
                    '<div class="dp-login-step"><b>3</b><span>It closes by itself and you\'re in</span></div>' +
                    "</div>";
                if (waiting) {
                    body += '<div class="dp-waiting"><span class="dp-dot dp-dot--pulse"></span>WAITING FOR YOU IN THE ' +
                        esc(upper(signIn.browser || "SIGN-IN")) + " WINDOW&hellip;</div>";
                } else if (signIn.state === "failed" && signIn.message) {
                    body += '<div class="dp-banner dp-banner--error is-shown">' + esc(signIn.message) + "</div>";
                }
                body += '<p class="dp-modal-fine">Browsing needs no account. The portal never sees your Steam password.</p>' +
                    '<div class="dp-modal-fine dp-line"><span>Trouble with the window?</span>' +
                    '<a class="dp-modal-link" href="#" data-action="open-login">Sign in another way</a></div>';
                actions = waiting
                    ? '<button class="dp-btn dp-btn--ghost" data-action="steam-cancel">CANCEL</button>' +
                      '<button class="dp-btn dp-btn--steam is-disabled">WINDOW OPEN&hellip;</button>'
                    : '<button class="dp-btn dp-btn--ghost" data-action="modal-cancel">LATER</button>' +
                      '<button class="dp-btn dp-btn--steam" data-action="steam-login"><span class="dp-steam-mark"></span>' +
                      (opened ? "TRY AGAIN" : "SIGN IN WITH STEAM") + "</button>";
            }

            refs.modalBox.innerHTML = '<div class="dp-modal-kicker">' + kicker + "</div>" + body +
                '<div class="dp-modal-actions">' + actions + "</div>";
        };

        const openLogin = function () {
            showModal({ kind: "login", opened: false }, "");
            renderLogin();
        };

        const steamLogin = function () {
            s.modal.opened = true;
            api("POST", "/auth/steam-login").then(function (res) {
                s.auth = res.data || s.auth;
                renderLogin();
            }).catch(function (e) {
                toast(e.message, "error");
                renderLogin();
            });
            renderLogin();
        };

        /** The manual fallback: the cookie-paste page in the web browser. */
        const startLogin = function () {
            if (env === "browser") {
                window.open("/login", "_blank");
                return;
            }
            api("POST", "/auth/open-browser").then(function () {
                toast("Sign-in page opened in your web browser", "info");
            }).catch(function (e) {
                toast(e.message, "error");
            });
        };

        const signOut = function () {
            api("POST", "/auth/logout").then(function () {
                toast("Signed out of acevo.gg", "info");
                closeModal();
                return Promise.all([loadAuth(), loadEvents()]);
            }).catch(function (e) {
                toast(e.message, "error");
            });
        };

        /**
         * Join a server. In game the host takes you straight to it (AC EVO's server list,
         * opened on that server with its password filled in); otherwise, or when that is not
         * possible from this screen, the join string goes on the clipboard for the Paste
         * button at the top right of the game's server list.
         */
        const joinServer = function (server, kind) {
            const what = kind === "race" ? "race server" : "practice server";
            const viaClipboard = function (prefix) {
                return api("POST", "/api/clipboard", { text: server.join }).then(function () {
                    toast((prefix ? prefix + " " : "") + "Copied the " + what + ". In AC EVO: Drive > Multiplayer > Server List > Paste.", "success");
                });
            };
            let attempt;
            try {
                attempt = opts.joinServer ? opts.joinServer(server.join) : null;
            } catch (e) {
                log("join failed: " + e.message);
                attempt = null;
            }
            Promise.resolve(attempt).then(function (result) {
                if (result && result.ok) {
                    toast("Opening the " + what + ": pick your car and press JOIN.", "success");
                    if (opts.onClose) {
                        opts.onClose();
                    }
                    return null;
                }
                return viaClipboard(result && result.reason);
            }).catch(function (e) {
                toast(e.message + " Server " + server.name + ".", "error");
            });
        };

        // ------------------------------------------------------- small parts

        const pipsHtml = function (count) {
            let html = "";
            for (let i = 0; i < Math.min(count, MAX_PIPS); i++) {
                html += '<span class="dp-pip"></span>';
            }
            if (count > MAX_PIPS) {
                html += '<span class="dp-pip-more">+' + (count - MAX_PIPS) + "</span>";
            }
            return html;
        };

        /** The one thing you can do with a race, sized for a row or the detail panel. */
        const actionHtml = function (race, phase, size) {
            const cls = size === "lg" ? " dp-btn--lg dp-btn--block" : "";
            const id = ' data-id="' + esc(race.id) + '"';
            if (s.busy[race.id]) {
                return '<button class="dp-btn dp-btn--ghost is-disabled' + cls + '"><span class="dp-spinner"></span>PROCESSING</button>';
            }
            // Your race's server is up: joining is the only thing left to do.
            if (raceServerOf(race) && (phase === "registered" || phase === "live")) {
                return '<button class="dp-btn dp-btn--join' + cls + '" data-action="join" data-value="race"' + id + ">" +
                    (size === "sm" ? "JOIN" : "JOIN RACE SERVER") + "</button>";
            }
            if (phase === "registered") {
                if (!canWithdraw(race, Date.now())) {
                    return '<span class="dp-state' + (size === "lg" ? " dp-state--lg" : "") + '">GRID LOCKED</span>';
                }
                return '<button class="dp-btn dp-btn--ghost dp-btn--withdraw' + cls + '" data-action="withdraw"' + id + ">WITHDRAW</button>";
            }
            if (phase === "open") {
                return authed()
                    ? '<button class="dp-btn dp-btn--go' + cls + '" data-action="register"' + id + ">REGISTER</button>"
                    : '<button class="dp-btn dp-btn--go dp-btn--signin' + cls + '" data-action="register"' + id + ">" +
                      (size === "lg" ? "SIGN IN TO REGISTER" : "REGISTER") + "</button>";
            }
            if (phase === "live") {
                return '<span class="dp-state dp-state--live' + (size === "lg" ? " dp-state--lg" : "") + '"><span class="dp-dot dp-dot--pulse"></span>LIVE</span>';
            }
            if (phase === "scheduled") {
                const opens = timeOf(race.registrationOpens);
                return '<span class="dp-state' + (size === "lg" ? " dp-state--lg" : "") + '">' + (opens ? "OPENS " + clockText(opens) : "NOT OPEN YET") + "</span>";
            }
            return '<span class="dp-state' + (size === "lg" ? " dp-state--lg" : "") + '">CLOSED</span>';
        };

        const raceServerOf = function (race) {
            return isMine(race) && race.raceServer && race.raceServer.join ? race.raceServer : null;
        };

        const practiceOf = function (race) {
            return (race.practiceServers || []).filter(function (p) { return p && p.join; });
        };

        /**
         * The detail panel's SERVERS block: your race server (or when it opens) and the
         * event's practice lobbies, each with a JOIN button and its password.
         */
        const serversHtml = function (race, phase, now) {
            const line = function (kind, label, server, action, value, primary) {
                return '<div class="dp-server dp-server--' + kind + '">' +
                    '<div class="dp-server-info"><div class="dp-server-kind">' + label + "</div>" +
                    '<div class="dp-server-name">' + esc(server.name) + "</div>" +
                    "</div>" +
                    '<button class="dp-btn ' + (primary ? "dp-btn--join" : "dp-btn--ghost") + '" data-action="' + action + '" data-value="' + esc(value) + '" data-id="' + esc(race.id) + '">JOIN</button>' +
                    "</div>";
            };
            let html = "";
            const raceServer = raceServerOf(race);
            if (raceServer) {
                html += line("race", "RACE SERVER", raceServer, "join", "race", true);
            } else if (isMine(race) && phase !== "finished") {
                const opens = timeOf(race.raceServerOpensAt);
                html += '<div class="dp-server dp-server--pending"><div class="dp-server-info"><div class="dp-server-kind">RACE SERVER</div>' +
                    '<div class="dp-server-name dp-line">' + (opens && opens > now
                        ? lineHtml(["Opens at " + clockText(opens), '<span data-relative="' + opens + '">' + relativeText(opens - now) + "</span>"])
                        : "<span>Opening any moment now</span>") + "</div></div></div>";
            }
            practiceOf(race).forEach(function (p, i) {
                html += line("practice", "PRACTICE &middot; OPEN TO ALL", p, "join", "practice:" + i, false);
            });
            if (!html && !authed()) {
                html = '<div class="dp-detail-hint">Sign in to see the practice servers.</div>';
            }
            return html ? '<div class="dp-detail-label dp-detail-label--others">SERVERS</div><div class="dp-servers">' + html + "</div>" : "";
        };

        /** "IN 12 MIN" with urgency colour, kept live by the tick. */
        const whenHtml = function (race, phase, now) {
            const start = timeOf(race.startTime);
            if (phase === "live") {
                return '<span class="dp-when dp-when--live">RACING</span>';
            }
            const closes = timeOf(race.registrationCloses);
            const urgent = (phase === "open" || phase === "registered") && start - now < 10 * MINUTE;
            return '<span class="dp-when' + (urgent ? " dp-when--soon" : "") + '" data-relative="' + start + '">' + relativeText(start - now) + "</span>" +
                (phase === "open" && closes && closes - now < 5 * MINUTE ? '<span class="dp-flag dp-flag--amber">CLOSING</span>' : "");
        };

        // ------------------------------------------------------------- render

        const renderTop = function () {
            refs.clock.textContent = clockText(Date.now());

            const connText = { online: "ONLINE", connecting: "CONNECTING", offline: "SERVER OFFLINE" };
            refs.connText.textContent = connText[s.conn] || upper(s.conn);
            refs.conn.className = "dp-conn dp-conn--" + s.conn;

            const expired = !authed() && s.auth && s.auth.expired;
            const signingIn = s.auth && s.auth.signIn && (s.auth.signIn.state === "waiting" || s.auth.signIn.state === "opening");
            refs.account.className = "dp-account " + (authed() ? "is-in" : expired ? "is-expired" : "is-out");
            refs.account.innerHTML = authed()
                ? '<span class="dp-account-dot"></span><span>' + esc(upper(s.auth.username || "SIGNED IN")) + "</span>"
                : '<span class="dp-account-dot"></span><span>' + (signingIn ? "SIGNING IN&hellip;" : expired ? "SIGN-IN EXPIRED" : "SIGN IN") + "</span>";

            // acevo.gg's header ratings, read with the race list; nothing until the first fetch.
            const ratings = authed() && s.auth.ratings;
            const ratingHtml = function (label, value) {
                const next = ratingsHtml ? " dp-rating--next" : "";
                return '<div class="dp-rating' + next + '"><span class="dp-rating-label">' + label + "</span><b>" + value + "</b></div>";
            };
            let ratingsHtml = "";
            if (ratings && typeof ratings.grid === "number") {
                ratingsHtml += ratingHtml("GRID" + (ratings.gridRank ? " &middot; " + esc(upper(ratings.gridRank)) : ""), thousands(ratings.grid));
            }
            if (ratings && typeof ratings.safety === "number") {
                ratingsHtml += ratingHtml("SAFETY", "SR " + ratings.safety.toFixed(2));
            }
            refs.ratings.innerHTML = ratingsHtml;
            refs.ratings.className = "dp-ratings" + (ratingsHtml ? " is-shown" : "");

            const view = function (key, label, hotkey) {
                return '<button class="dp-view' + (s.view === key ? " is-active" : "") + '" data-action="view" data-value="' + key + '">' +
                    label + (env === "browser" ? '<span class="dp-kbd">' + hotkey + "</span>" : "") + "</button>";
            };
            refs.views.innerHTML = view("timeline", "UP NEXT", "1") + view("series", "BY SERIES", "2") + view("results", "RESULTS", "3");
        };

        const heroServerLine = function (race, live, start, closes, now) {
            if (raceServerOf(race)) {
                return '<span class="dp-hero-open">RACE SERVER OPEN</span>';
            }
            const opens = timeOf(race.raceServerOpensAt);
            if (opens && opens > now) {
                return "SERVER OPENS " + clockText(opens);
            }
            if (live) {
                return "WAITING FOR THE SERVER";
            }
            return dayText(start, now) + " " + clockText(start) + (closes && closes > now ? " &middot; GRID LOCKS " + clockText(closes) : "");
        };

        /** JOIN RACE once the server is up; until then, a way into practice. */
        const heroJoinHtml = function (race) {
            const id = ' data-id="' + esc(race.id) + '"';
            if (raceServerOf(race)) {
                return '<div class="dp-hero-cta"><button class="dp-btn dp-btn--join dp-btn--lg dp-btn--pulse" data-action="join" data-value="race"' + id + ">JOIN RACE</button></div>";
            }
            if (practiceOf(race).length) {
                return '<div class="dp-hero-cta"><button class="dp-btn dp-btn--ghost" data-action="join" data-value="practice:0"' + id + ">JOIN PRACTICE</button></div>";
            }
            return "";
        };

        const renderHero = function (now) {
            const mine = myNext(now);
            if (mine) {
                const start = timeOf(mine.startTime);
                const live = now >= start;
                const closes = timeOf(mine.registrationCloses);
                refs.hero.className = "dp-hero dp-hero--mine dp-tone-" + toneFor(mine.carClass) + (live ? " is-live" : "");
                refs.hero.innerHTML =
                    '<div class="dp-hero-bar"></div>' +
                    '<div class="dp-hero-main" data-action="select" data-id="' + esc(mine.id) + '">' +
                    '<div class="dp-hero-kicker"><span class="dp-dot' + (live ? " dp-dot--live dp-dot--pulse" : " dp-dot--ok") + '"></span>' +
                    (live ? "YOUR RACE IS ON" : "YOU'RE ON THE GRID") + "</div>" +
                    '<div class="dp-hero-title">' + esc(mine.series) + "</div>" +
                    '<div class="dp-hero-sub">' + [
                        esc(upper(trackText(mine))),
                        mine.car ? esc(upper(mine.car)) : "",
                        driversText(mine.registeredCount),
                        mine.registeredSplit ? "SPLIT " + mine.registeredSplit : ""
                    ].filter(Boolean).join(" &middot; ") + "</div>" +
                    "</div>" +
                    '<div class="dp-hero-count">' +
                    '<div class="dp-hero-count-label">' + (live ? "STARTED AT " + clockText(start) : "LIGHTS OUT IN") + "</div>" +
                    '<div class="dp-hero-count-value" data-countdown="' + start + '">' + (live ? "LIVE" : countdownText(start - now)) + "</div>" +
                    '<div class="dp-hero-count-at">' + heroServerLine(mine, live, start, closes, now) + "</div>" +
                    "</div>" +
                    heroJoinHtml(mine);
                return;
            }

            const next = suggestion(now);
            if (next) {
                const start = timeOf(next.startTime);
                refs.hero.className = "dp-hero dp-hero--idle dp-tone-" + toneFor(next.carClass);
                refs.hero.innerHTML =
                    '<div class="dp-hero-bar"></div>' +
                    '<div class="dp-hero-main" data-action="select" data-id="' + esc(next.id) + '">' +
                    '<div class="dp-hero-kicker">NO RACE BOOKED &middot; ' + (next.registeredCount ? "JUMP IN" : "NEXT UP") + "</div>" +
                    '<div class="dp-hero-title">' + esc(next.series) + "</div>" +
                    '<div class="dp-hero-sub dp-line">' + lineHtml([
                        esc(upper(trackText(next))),
                        clockText(start),
                        '<span data-relative="' + start + '">' + relativeText(start - now) + "</span>",
                        driversText(next.registeredCount)
                    ]) + "</div>" +
                    "</div>" +
                    '<div class="dp-hero-cta">' + actionHtml(next, "open", "md") + "</div>";
                return;
            }

            refs.hero.className = "dp-hero dp-hero--empty";
            refs.hero.innerHTML = "";
        };

        const renderFilters = function (now) {
            refs.filters.className = "dp-filters";
            const races = upcoming(now);
            const counts = { all: races.length, open: 0, mine: 0 };
            const classes = [];
            races.forEach(function (r) {
                if (phaseOf(r, now) === "open") {
                    counts.open++;
                }
                if (isMine(r)) {
                    counts.mine++;
                }
                if (r.carClass && classes.indexOf(r.carClass) < 0) {
                    classes.push(r.carClass);
                }
            });
            classes.sort();

            const tab = function (key, label) {
                return '<button class="dp-seg' + (s.filter === key ? " is-active" : "") + '" data-action="filter" data-value="' + key + '">' +
                    label + '<span class="dp-seg-count">' + counts[key] + "</span></button>";
            };
            const chip = function (value, label, tone) {
                return '<button class="dp-chip' + (s.classFilter === value ? " is-active" : "") +
                    (tone ? " dp-tone-" + tone : "") + '" data-action="class" data-value="' + esc(value) + '">' +
                    (tone ? '<span class="dp-chip-dot"></span>' : "") + label + "</button>";
            };

            refs.filters.innerHTML =
                '<div class="dp-segs">' + tab("all", "ALL") + tab("open", "OPEN") + tab("mine", "MY RACES") + "</div>" +
                '<div class="dp-chips">' + chip("", "EVERY CLASS", "") +
                classes.map(function (c) { return chip(c, esc(upper(c)), toneFor(c)); }).join("") + "</div>";
        };

        const timelineRow = function (race, now, selectedId, popular) {
            const phase = phaseOf(race, now);
            const start = timeOf(race.startTime);
            const count = race.registeredCount || 0;
            const tone = toneFor(race.carClass);
            return '<div class="dp-row dp-row--' + phase + " dp-tone-" + tone + (race.id === selectedId ? " is-selected" : "") +
                '" data-action="select" data-id="' + esc(race.id) + '">' +
                '<div class="dp-row-time"><div class="dp-row-clock">' + clockText(start) + "</div>" + whenHtml(race, phase, now) + "</div>" +
                '<div class="dp-row-bar"></div>' +
                '<div class="dp-row-info">' +
                '<div class="dp-row-title">' + esc(race.series) +
                (isMine(race) ? '<span class="dp-flag dp-flag--green">ON THE GRID</span>' : "") +
                (race.id === popular ? '<span class="dp-flag dp-flag--hot">POPULAR</span>' : "") + "</div>" +
                '<div class="dp-row-sub dp-line">' + lineHtml([esc(upper(trackText(race))), esc(upper(race.carClass))], "/") + "</div>" +
                "</div>" +
                '<div class="dp-row-drivers' + (count ? " has-drivers" : "") + '">' +
                '<div class="dp-row-count"><b>' + count + "</b>" + (count === 1 ? "DRIVER" : "DRIVERS") + "</div>" +
                '<div class="dp-pips">' + pipsHtml(count) + "</div>" +
                "</div>" +
                '<div class="dp-row-act">' + actionHtml(race, phase, "sm") + "</div>" +
                "</div>";
        };

        const renderTimeline = function (races, now) {
            const selected = (detailRace(now) || {}).id;
            const popular = popularId(now);
            let html = "";
            let current = "";
            races.forEach(function (race) {
                const bucket = bucketOf(race, now);
                if (bucket.key !== current) {
                    current = bucket.key;
                    const inBucket = races.filter(function (r) { return bucketOf(r, now).key === bucket.key; }).length;
                    html += '<div class="dp-group dp-group--' + bucket.key + '"><span>' + bucket.label + '</span><i></i><em>' + inBucket + "</em></div>";
                }
                html += timelineRow(race, now, selected, popular);
            });
            return html;
        };

        const groupSeries = function (races) {
            const groups = {};
            const order = [];
            races.forEach(function (race) {
                const key = race.acevoEventId || race.series;
                if (!groups[key]) {
                    groups[key] = { key: key, first: race, races: [] };
                    order.push(key);
                }
                groups[key].races.push(race);
            });
            return order.map(function (key) { return groups[key]; }).sort(function (a, b) {
                const aMine = a.races.some(isMine) ? 0 : 1;
                const bMine = b.races.some(isMine) ? 0 : 1;
                return aMine - bMine || timeOf(a.races[0].startTime) - timeOf(b.races[0].startTime);
            });
        };

        const seriesCard = function (group, now, selectedId) {
            const r0 = group.first;
            const tone = toneFor(r0.carClass);
            const total = group.races.reduce(function (sum, r) { return sum + (r.registeredCount || 0); }, 0);
            const picture = env === "browser" && r0.thumbnail
                ? ' style="background-image: linear-gradient(90deg, rgba(16,17,20,0.96) 35%, rgba(16,17,20,0.55)), url(\'' + esc(r0.thumbnail) + '\')"'
                : "";
            const facts = [];
            const raceLength = r0.sessions && r0.sessions.race;
            if (raceLength) {
                facts.push("RACE " + sessionText(raceLength));
            } else if (r0.durationMinutes) {
                facts.push(r0.durationMinutes + " MIN");
            }
            if (r0.conditions) {
                facts.push(esc(upper(r0.conditions)));
            }

            const chips = group.races.slice(0, 12).map(function (race) {
                const phase = phaseOf(race, now);
                const start = timeOf(race.startTime);
                return '<button class="dp-time dp-time--' + phase + (race.id === selectedId ? " is-selected" : "") +
                    '" data-action="select" data-id="' + esc(race.id) + '">' +
                    "<b>" + clockText(start) + "</b>" +
                    "<span>" + (phase === "live" ? "LIVE" : isMine(race) ? "YOU'RE IN" : (race.registeredCount || 0) + " DRV") + "</span>" +
                    "</button>";
            }).join("");

            return '<article class="dp-card dp-tone-' + tone + (group.races.some(isMine) ? " is-mine" : "") + '">' +
                '<div class="dp-card-head"' + picture + ">" +
                '<div class="dp-card-badge">' + esc(upper(r0.carClass || "").slice(0, 10)) + "</div>" +
                '<div class="dp-card-title">' + esc(r0.series) + "</div>" +
                '<div class="dp-card-sub">' + esc(upper(trackText(r0))) + "</div>" +
                '<div class="dp-card-facts">' + facts.map(function (f) { return "<span>" + f + "</span>"; }).join("") + "</div>" +
                '<div class="dp-card-total' + (total ? " has-drivers" : "") + '"><b>' + total + "</b>DRIVERS</div>" +
                "</div>" +
                '<div class="dp-card-times">' + chips + "</div>" +
                "</article>";
        };

        const renderSeries = function (races, now) {
            const selected = (detailRace(now) || {}).id;
            return '<div class="dp-cards">' + groupSeries(races).map(function (g) { return seriesCard(g, now, selected); }).join("") + "</div>";
        };

        const renderBanner = function () {
            // The page loaded but the markup moved. Say so loudly and offer the support
            // report: this is exactly the case a bug report needs.
            if (s.loadStale) {
                const message = s.loadError || s.warning || "acevo.gg's pages no longer match what the portal reads.";
                const tone = s.races.length ? "dp-banner--warn" : "dp-banner--error";
                refs.banner.className = "dp-banner " + tone + " is-shown";
                refs.banner.innerHTML = "<b>ACEVO.GG CHANGED</b><p>" + esc(message) + "</p>" +
                    '<button class="dp-btn dp-btn--ghost" data-action="diagnostics">COPY DIAGNOSTICS</button>' +
                    '<button class="dp-btn dp-btn--ghost" data-action="refresh">TRY AGAIN</button>';
                return;
            }
            if (s.loadError && s.races.length === 0) {
                const offlineHelp = s.conn === "offline"
                    ? "<p>Start <b>ACE Daily Portal</b> on this PC (the DailyPortal app you installed it with). The portal reconnects by itself.</p>"
                    : "";
                refs.banner.className = "dp-banner dp-banner--error is-shown";
                refs.banner.innerHTML = "<b>CAN'T REACH THE COMPANION</b><p>" + esc(s.loadError) + "</p>" + offlineHelp +
                    '<button class="dp-btn dp-btn--ghost" data-action="refresh">TRY AGAIN</button>';
                return;
            }
            if (s.warning) {
                refs.banner.className = "dp-banner dp-banner--warn is-shown";
                refs.banner.innerHTML = "<b>" + esc(s.warning) + "</b>" +
                    (!authed() ? ' <a href="#" data-action="auth">SIGN IN</a>' : "");
                return;
            }
            refs.banner.className = "dp-banner";
            refs.banner.innerHTML = "";
        };

        const skeleton = function () {
            let html = '<div class="dp-group"><span>LOADING RACES</span><i></i></div>';
            for (let i = 0; i < 6; i++) {
                html += '<div class="dp-row dp-row--skeleton"><div class="dp-row-time"><div class="dp-sk dp-sk--clock"></div></div>' +
                    '<div class="dp-row-bar"></div><div class="dp-row-info"><div class="dp-sk dp-sk--title"></div><div class="dp-sk dp-sk--sub"></div></div></div>';
            }
            return html;
        };

        const emptyHtml = function () {
            const what = s.filter === "mine"
                ? ["NOTHING BOOKED YET", "Pick a race from UP NEXT and press REGISTER."]
                : s.filter === "open"
                ? ["NO RACE OPEN RIGHT NOW", "acevo.gg opens registration 4 hours before each start."]
                : s.classFilter
                ? ["NO " + esc(upper(s.classFilter)) + " RACES COMING UP", "Try every class."]
                : ["NO UPCOMING RACES", "Check back in a little while."];
            return '<div class="dp-empty"><div class="dp-empty-mark"></div><b>' + what[0] + "</b><p>" + what[1] + "</p>" +
                (s.filter !== "all" || s.classFilter ? '<button class="dp-btn dp-btn--ghost" data-action="clear-filters">SHOW ALL RACES</button>' : "") +
                "</div>";
        };

        const renderList = function (now) {
            renderBanner();
            if (s.loading) {
                refs.list.innerHTML = skeleton();
                syncScroll();
                return;
            }
            const races = upcoming(now).filter(function (r) { return passesFilters(r, now); });
            if (races.length === 0) {
                refs.list.innerHTML = s.loadError ? "" : emptyHtml();
            } else {
                refs.list.innerHTML = s.view === "series" ? renderSeries(races, now) : renderTimeline(races, now);
            }
            syncScroll();
        };

        // ------------------------------------------------------------- results UI

        const resultsSkeleton = function () {
            let html = '<div class="dp-group"><span>LOADING RESULTS</span><i></i></div>';
            for (let i = 0; i < 5; i++) {
                html += '<div class="dp-result dp-result--skeleton"><div class="dp-result-pos"></div>' +
                    '<div class="dp-result-info"><div class="dp-sk dp-sk--title"></div><div class="dp-sk dp-sk--sub"></div></div></div>';
            }
            return html;
        };

        const resultsEmpty = function () {
            if (!authed()) {
                return '<div class="dp-empty"><div class="dp-empty-mark"></div><b>SIGN IN TO SEE YOUR RESULTS</b>' +
                    '<p>Your acevo.gg race history, classifications and standings live here.</p>' +
                    '<button class="dp-btn dp-btn--signin" data-action="auth">SIGN IN</button></div>';
            }
            return '<div class="dp-empty"><div class="dp-empty-mark"></div><b>NO RESULTS YET</b>' +
                '<p>Finish a daily race on acevo.gg and it appears here.</p></div>';
        };

        const resultRow = function (result, selected) {
            const tone = resultTone(result.position);
            return '<div class="dp-result dp-tone-slate dp-pos--' + tone + (selected ? " is-selected" : "") +
                '" data-action="result" data-id="' + esc(result.id) + '">' +
                '<div class="dp-result-pos"><b>' + esc(result.position || "—") + "</b><span>" + esc(resultLabel(result)) + "</span></div>" +
                '<div class="dp-result-info">' +
                '<div class="dp-result-title">' + esc(result.series) +
                (result.position === 1 ? '<span class="dp-flag dp-flag--gold">WIN</span>' : "") + "</div>" +
                '<div class="dp-result-sub">' + esc(upper(result.round)) + "</div>" +
                "</div>" +
                '<div class="dp-result-when">' + esc(resultWhen(result)) + "</div>" +
                '<div class="dp-result-go">VIEW</div>' +
                "</div>";
        };

        const renderResultsList = function () {
            // The race list's offline/sign-in banner does not apply to the history.
            refs.banner.className = "dp-banner";
            refs.banner.innerHTML = "";
            if (!authed()) {
                refs.list.innerHTML = resultsEmpty();
                syncScroll();
                return;
            }
            if (s.resultsLoading && s.results.length === 0) {
                refs.list.innerHTML = resultsSkeleton();
                syncScroll();
                return;
            }
            if (s.resultsError && s.results.length === 0) {
                refs.list.innerHTML = '<div class="dp-banner dp-banner--error is-shown"><b>CAN\'T LOAD YOUR RESULTS</b>' +
                    "<p>" + esc(s.resultsError) + "</p>" +
                    '<button class="dp-btn dp-btn--ghost" data-action="results-retry">TRY AGAIN</button></div>';
                syncScroll();
                return;
            }
            if (s.results.length === 0) {
                refs.list.innerHTML = resultsEmpty();
                syncScroll();
                return;
            }

            let html = "";
            let current = "";
            s.results.forEach(function (result) {
                const group = monthText(result.date);
                if (group !== current) {
                    current = group;
                    const count = s.results.filter(function (r) { return monthText(r.date) === group; }).length;
                    html += '<div class="dp-group"><span>' + esc(group) + '</span><i></i><em>' + count + "</em></div>";
                }
                html += resultRow(result, result.id === s.selectedResultId);
            });
            if (s.resultsNextPage) {
                html += '<button class="dp-more" data-action="results-more">LOAD MORE RESULTS</button>';
            }
            if (s.resultsLoading) {
                html += '<div class="dp-results-loading">LOADING MORE</div>';
            }
            refs.list.innerHTML = html;
            syncScroll();
        };

        const renderResultsHero = function () {
            const stats = resultStats();
            let sub;
            if (!authed()) {
                sub = "SIGN IN WITH YOUR ACEVO.GG ACCOUNT TO SEE YOUR RACE HISTORY";
            } else if (stats.counted === 0) {
                sub = "YOUR FINISHED DAILY RACES, CLASSIFICATIONS AND STANDINGS";
            } else {
                sub = stats.counted + (stats.counted === 1 ? " RACE LOADED" : " RACES LOADED") +
                    " &middot; " + stats.wins + (stats.wins === 1 ? " WIN" : " WINS") +
                    " &middot; " + stats.podiums + (stats.podiums === 1 ? " PODIUM" : " PODIUMS") +
                    (stats.best ? " &middot; BEST P" + stats.best : "");
            }
            refs.hero.className = "dp-hero dp-hero--idle dp-tone-slate";
            refs.hero.innerHTML =
                '<div class="dp-hero-bar"></div>' +
                '<div class="dp-hero-main">' +
                '<div class="dp-hero-kicker"><span class="dp-dot dp-dot--ok"></span>YOUR RECORD</div>' +
                '<div class="dp-hero-title">MY RESULTS</div>' +
                '<div class="dp-hero-sub">' + sub + "</div>" +
                "</div>" +
                '<div class="dp-hero-cta">' +
                (authed()
                    ? '<button class="dp-btn dp-btn--ghost" data-action="results-refresh">REFRESH</button>'
                    : '<button class="dp-btn dp-btn--signin" data-action="auth">SIGN IN</button>') +
                "</div>";
        };

        const classificationHtml = function (result, classification) {
            if (classification.status === "loading") {
                return '<div class="dp-detail-label">CLASSIFICATION</div><div class="dp-detail-hint">Loading the full field&hellip;</div>';
            }
            if (classification.status === "error") {
                return '<div class="dp-detail-label">CLASSIFICATION</div>' +
                    '<div class="dp-detail-hint">' + esc(classification.error) + "</div>" +
                    '<button class="dp-btn dp-btn--ghost dp-btn--block" data-action="result-retry" data-id="' + esc(result.id) + '">TRY AGAIN</button>';
            }

            const rows = (classification.data && classification.data.rows) || [];
            const me = rows.filter(function (row) { return row.position === result.position; })[0];
            let shown = rows.slice(0, 10);
            if (me && shown.indexOf(me) < 0) {
                shown = shown.concat([me]);
            }

            let html = '<div class="dp-detail-label">CLASSIFICATION</div><div class="dp-class">' +
                '<div class="dp-class-row dp-class-row--head">' +
                '<span class="dp-class-pos">P</span>' +
                '<span class="dp-class-driver">DRIVER</span>' +
                '<span class="dp-class-lap">BEST</span>' +
                '<span class="dp-class-pts">PTS</span></div>';
            shown.forEach(function (row) {
                const you = row.position === result.position;
                html += '<div class="dp-class-row' + (you ? " is-you" : "") + '">' +
                    '<span class="dp-class-pos">' + esc(row.position || "—") + "</span>" +
                    '<span class="dp-class-driver">' + esc(row.driver) + "</span>" +
                    '<span class="dp-class-lap">' + esc(row.bestLap || "—") + "</span>" +
                    '<span class="dp-class-pts">' + esc(row.points === undefined || row.points === null ? "—" : row.points) + "</span>" +
                    "</div>";
            });
            html += "</div>";
            if (rows.length > shown.length) {
                html += '<div class="dp-detail-hint">TOP 10 SHOWN &middot; THE FULL FIELD IS ON ACEVO.GG</div>';
            }
            return html;
        };

        const standingsHtml = function (result, standings) {
            if (standings.status === "loading") {
                return '<div class="dp-detail-label dp-detail-label--others">SERIES STANDINGS</div><div class="dp-detail-hint">Loading the standings&hellip;</div>';
            }
            if (standings.status === "error") {
                return '<div class="dp-detail-label dp-detail-label--others">SERIES STANDINGS</div>' +
                    '<div class="dp-detail-hint">' + esc(standings.error) + "</div>";
            }

            const rows = (standings.data && standings.data.rows) || [];
            const me = ownDriverName(result.id);
            let shown = rows.slice(0, 10);
            const mine = rows.filter(function (row) { return me && row.driver === me; })[0];
            if (mine && shown.indexOf(mine) < 0) {
                shown = shown.concat([mine]);
            }

            let html = '<div class="dp-detail-label dp-detail-label--others">SERIES STANDINGS</div><div class="dp-class">' +
                '<div class="dp-class-row dp-class-row--head">' +
                '<span class="dp-class-pos">P</span>' +
                '<span class="dp-class-driver">DRIVER</span>' +
                '<span class="dp-class-pts">PTS</span></div>';
            shown.forEach(function (row) {
                html += '<div class="dp-class-row' + (me && row.driver === me ? " is-you" : "") + '">' +
                    '<span class="dp-class-pos">' + esc(row.position || "—") + "</span>" +
                    '<span class="dp-class-driver">' + esc(row.driver) + "</span>" +
                    '<span class="dp-class-pts">' + esc(row.points) + "</span>" +
                    "</div>";
            });
            html += "</div>";
            if (rows.length > shown.length) {
                html += '<div class="dp-detail-hint">TOP 10 SHOWN &middot; THE FULL TABLE IS ON ACEVO.GG</div>';
            }
            return html;
        };

        const resultDetailHtml = function (result) {
            const classification = s.classification[result.id];
            const ready = classification && classification.status === "ready" ? classification.data : null;
            const tone = ready && ready.carClass ? toneFor(ready.carClass) : "slate";
            const rows = (ready && ready.rows) || [];
            const mine = rows.filter(function (row) { return row.position === result.position; })[0];

            const facts = [];
            facts.push('<div class="dp-fact"><b>' + esc(resultLabel(result)) + "</b><span>FINISH</span></div>");
            if (mine && mine.bestLap) {
                facts.push('<div class="dp-fact"><b>' + esc(mine.bestLap) + "</b><span>BEST LAP</span></div>");
            }
            if (mine && mine.points !== undefined) {
                facts.push('<div class="dp-fact"><b>' + esc(mine.points) + "</b><span>POINTS</span></div>");
            }

            const standings = s.standings[result.id];
            return '<div class="dp-detail dp-tone-' + tone + ' dp-detail--finished">' +
                '<div class="dp-detail-head">' +
                (s.wide ? "" : '<button class="dp-icon dp-detail-close" data-action="sheet-close">CLOSE</button>') +
                '<div class="dp-detail-kicker"><span class="dp-chip-dot"></span>' + esc(resultWhen(result)) + "</div>" +
                '<div class="dp-detail-title">' + esc(result.series) + "</div>" +
                '<div class="dp-detail-sub">' +
                (ready && ready.track ? esc(upper(ready.track)) + " &middot; " : "") +
                (ready && ready.carClass ? esc(upper(ready.carClass)) : "FINISHED RACE") + "</div>" +
                "</div>" +
                '<div class="dp-detail-body">' +
                '<div class="dp-facts">' + facts.join("") + "</div>" +
                (s.showStandings && standings
                    ? standingsHtml(result, standings)
                    : classification
                    ? classificationHtml(result, classification)
                    : '<div class="dp-detail-hint">Loading the classification&hellip;</div>') +
                '<div class="dp-detail-act">' +
                '<button class="dp-btn dp-btn--ghost dp-btn--block" data-action="result-standings" data-id="' + esc(result.id) + '">' +
                (s.showStandings ? "HIDE STANDINGS" : "SERIES STANDINGS") + "</button></div>" +
                (result.resultsPath && env === "browser"
                    ? '<div class="dp-detail-act dp-detail-act--sub">' +
                      '<a class="dp-btn dp-btn--ghost dp-btn--block" href="https://acevo.gg' + esc(result.resultsPath) + '" target="_blank" rel="noreferrer">OPEN ON ACEVO.GG</a></div>'
                    : "") +
                "</div></div>";
        };

        const renderResultsDetail = function () {
            const result = s.selectedResultId ? findResult(s.selectedResultId) : null;
            const html = result ? resultDetailHtml(result)
                : '<div class="dp-detail dp-detail--none"><div class="dp-empty-mark"></div><b>PICK A RESULT</b><p>Its full classification and the series standings show up here.</p></div>';

            if (s.wide) {
                refs.side.innerHTML = html;
                shell.className = shellBase + " is-wide";
            } else {
                refs.side.innerHTML = "";
                shell.className = shellBase + " is-narrow" + (s.sheetOpen && result ? " has-sheet" : "");
                if (s.sheetOpen && result) {
                    if (!s.modal || s.modal.kind === "sheet") {
                        showModal({ kind: "sheet" }, html);
                    }
                }
            }
        };

        const renderResultsView = function () {
            if (s.destroyed) {
                return;
            }
            const now = Date.now();
            renderResultsHero(now);
            renderResultsList(now);
            renderResultsDetail(now);
            renderFoot();
        };

        const fillPercent = function (from, to, now) {
            if (now <= from) {
                return 0;
            }
            if (now >= to || to <= from) {
                return 100;
            }
            return Math.round(((now - from) / (to - from)) * 1000) / 10;
        };

        /**
         * Where a race is in its life: registration -> grid locked -> race. Three segments
         * that fill as time passes (not to scale: a 4-hour window next to a 30-second lock
         * would hide the part that matters), each labelled with when it begins.
         */
        const phasesHtml = function (race, now) {
            const start = timeOf(race.startTime);
            const opens = timeOf(race.registrationOpens);
            const closes = timeOf(race.registrationCloses);
            if (!opens || !closes) {
                return "";
            }
            const end = start + (race.durationMinutes || 20) * MINUTE;
            const seg = function (cls, label, from, to) {
                const state = now >= to ? " is-past" : now >= from ? " is-now" : "";
                return '<div class="dp-phase dp-phase--' + cls + state + '">' +
                    '<div class="dp-phase-bar"><div class="dp-phase-fill" data-fill="' + from + ":" + to + '" style="width:' + fillPercent(from, to, now) + '%"></div></div>' +
                    '<div class="dp-phase-label">' + label + "</div>" +
                    '<div class="dp-phase-time">' + clockText(from) + "</div>" +
                    "</div>";
            };
            return '<div class="dp-phases">' +
                seg("reg", "REGISTRATION", opens, closes) +
                seg("grid", "GRID LOCKED", closes, start) +
                seg("race", "RACE" + (race.sessions && race.sessions.race
                    ? " &middot; " + sessionText(race.sessions.race)
                    : race.durationMinutes ? " &middot; " + race.durationMinutes + " MIN" : ""), start, end) +
                "</div>";
        };

        const detailHtml = function (race, now) {
            const phase = phaseOf(race, now);
            const start = timeOf(race.startTime);
            const tone = toneFor(race.carClass);
            const count = race.registeredCount || 0;
            const live = phase === "live";
            const siblings = upcoming(now).filter(function (r) {
                return (r.acevoEventId || r.series) === (race.acevoEventId || race.series);
            });
            const picture = env === "browser" && race.thumbnail
                ? ' style="background-image: linear-gradient(180deg, rgba(16,17,20,0.25), rgba(16,17,20,0.98)), url(\'' + esc(race.thumbnail) + '\')"'
                : "";

            const facts = [];
            facts.push('<div class="dp-fact"><b class="' + (count ? "has-drivers" : "") + '">' + count + "</b><span>" + (count === 1 ? "DRIVER" : "DRIVERS") + "</span></div>");
            const sessions = race.sessions || null;
            if (!sessions && race.durationMinutes) {
                facts.push('<div class="dp-fact"><b>' + race.durationMinutes + "</b><span>MINUTES</span></div>");
            }
            if (race.splits) {
                facts.push('<div class="dp-fact"><b>' + race.splits + "</b><span>" + (race.splits === 1 ? "SPLIT" : "SPLITS") + "</span></div>");
            }
            // Practice, qualifying and race, as acevo.gg's event card shows them.
            const sessionFacts = sessions
                ? [["PRACTICE", sessions.practice], ["QUALIFYING", sessions.qualifying], ["RACE", sessions.race]]
                    .filter(function (pair) { return pair[1]; })
                    .map(function (pair) {
                        return '<div class="dp-fact"><b>' + sessionText(pair[1]) + "</b><span>" + pair[0] + "</span></div>";
                    })
                : [];

            const others = siblings.filter(function (r) { return r.id !== race.id; }).slice(0, 8).map(function (r) {
                const p = phaseOf(r, now);
                return '<button class="dp-time dp-time--' + p + '" data-action="select" data-id="' + esc(r.id) + '">' +
                    "<b>" + clockText(timeOf(r.startTime)) + "</b><span>" + (p === "live" ? "LIVE" : isMine(r) ? "YOU'RE IN" : (r.registeredCount || 0) + " DRV") + "</span></button>";
            }).join("");

            const countdownLabel = live ? "RACING SINCE " + clockText(start)
                : phase === "registered" ? "LIGHTS OUT IN"
                : "STARTS IN";

            return '<div class="dp-detail dp-tone-' + tone + " dp-detail--" + phase + '">' +
                '<div class="dp-detail-head"' + picture + ">" +
                (s.wide ? "" : '<button class="dp-icon dp-detail-close" data-action="sheet-close">CLOSE</button>') +
                '<div class="dp-detail-kicker"><span class="dp-chip-dot"></span>' + esc(upper(race.carClass)) +
                (race.conditions ? " &middot; " + esc(upper(race.conditions)) : "") + "</div>" +
                '<div class="dp-detail-title">' + esc(race.series) + "</div>" +
                '<div class="dp-detail-sub">' + esc(upper(trackText(race))) + "</div>" +
                "</div>" +
                '<div class="dp-detail-body">' +
                '<div class="dp-detail-start">' +
                '<div><div class="dp-detail-label">' + dayText(start, now) + '</div><div class="dp-detail-clock">' + clockText(start) + "</div></div>" +
                '<div class="dp-detail-countdown"><div class="dp-detail-label">' + countdownLabel + "</div>" +
                '<div class="dp-detail-count' + (live ? " is-live" : "") + '"' + (live ? "" : ' data-countdown="' + start + '"') + ">" +
                (live ? "LIVE" : countdownText(start - now)) + "</div></div>" +
                "</div>" +
                '<div class="dp-facts">' + facts.join("") + "</div>" +
                (count ? '<div class="dp-pips dp-pips--lg">' + pipsHtml(count) + "</div>" : '<div class="dp-detail-hint">Be the first on the grid.</div>') +
                (sessionFacts.length ? '<div class="dp-facts dp-facts--sessions">' + sessionFacts.join("") + "</div>" : "") +
                phasesHtml(race, now) +
                '<div class="dp-detail-act">' + actionHtml(race, phase, "lg") + "</div>" +
                serversHtml(race, phase, now) +
                (raceServerOf(race) && phase !== "live" && canWithdraw(race, now) ? '<div class="dp-detail-act dp-detail-act--sub">' +
                    '<button class="dp-btn dp-btn--ghost dp-btn--withdraw dp-btn--block" data-action="withdraw" data-id="' + esc(race.id) + '">WITHDRAW</button></div>' : "") +
                (others ? '<div class="dp-detail-label dp-detail-label--others">MORE ' + esc(upper(race.series)) + "</div>" +
                    '<div class="dp-times">' + others + "</div>" : "") +
                (race.description ? '<p class="dp-detail-desc">' + esc(race.description) + "</p>" : "") +
                "</div></div>";
        };

        const renderDetail = function (now) {
            const race = detailRace(now);
            if (race) {
                prefetchForm(race);
            }
            const html = race ? detailHtml(race, now)
                : '<div class="dp-detail dp-detail--none"><div class="dp-empty-mark"></div><b>PICK A RACE</b><p>Its start, drivers and registration window show up here.</p></div>';
            if (s.wide) {
                refs.side.innerHTML = html;
                shell.className = shellBase + " is-wide";
            } else {
                refs.side.innerHTML = "";
                shell.className = shellBase + " is-narrow" + (s.sheetOpen ? " has-sheet" : "");
                if (s.sheetOpen && race) {
                    if (!s.modal || s.modal.kind === "sheet") {
                        showModal({ kind: "sheet" }, html);
                    }
                }
            }
        };

        const renderFoot = function () {
            refs.source.innerHTML = s.updatedAt
                ? '<span class="dp-dot dp-dot--ok"></span>LIVE FROM ACEVO.GG' + (authed() ? "" : " &middot; BROWSING AS GUEST")
                : "&nbsp;";
            refs.keys.innerHTML = env === "browser"
                ? "<span class=\"dp-kbd\">&uarr;</span><span class=\"dp-kbd\">&darr;</span> PICK <span class=\"dp-kbd\">ENTER</span> REGISTER <span class=\"dp-kbd\">R</span> REFRESH <span class=\"dp-kbd\">3</span> RESULTS"
                : "";
            refs.updated.innerHTML = s.updatedAt ? "UPDATED " + clockText(s.updatedAt) + (env === "game" ? " &middot; " + upper(transport.name) : "") : "&nbsp;";
            refs.update.innerHTML = s.update
                ? (s.update.staged
                    ? (env === "browser"
                        ? '<a href="' + esc(s.update.url) + '" target="_blank" rel="noopener">UPDATE ' + esc(s.update.latest) + " READY</a>"
                        : "UPDATE " + esc(s.update.latest) + " READY")
                    : env === "browser"
                        ? '<a href="' + esc(s.update.url) + '" target="_blank" rel="noopener">UPDATE ' + esc(s.update.latest) + " AVAILABLE</a>"
                        : "UPDATE " + esc(s.update.latest))
                : "&nbsp;";
        };

        const renderAll = function () {
            const now = Date.now();
            renderTop();
            if (s.view === "results") {
                refs.filters.className = "dp-filters is-hidden";
                ensureResults();
                renderResultsHero(now);
                renderResultsList(now);
                renderResultsDetail(now);
            } else {
                renderHero(now);
                renderFilters(now);
                renderList(now);
                renderDetail(now);
            }
            renderFoot();
            if (opts.onNext) {
                const mine = myNext(now);
                opts.onNext(mine ? { series: mine.series, start: timeOf(mine.startTime), serverOpen: Boolean(raceServerOf(mine)) } : null);
            }
        };

        // -------------------------------------------------------- live clock

        const measure = function () {
            const width = shell.clientWidth || root.clientWidth || 0;
            if (!width) {
                return;
            }
            // In rem so the layout follows the game's resolution scaling too. Measured from a
            // 10rem probe: Gameface's getComputedStyle does not report the cascade.
            const rem = (refs.remProbe.offsetWidth || 160) / 10;
            const wide = width / rem >= WIDE_REM;
            if (wide !== s.wide) {
                s.wide = wide;
                if (wide && s.modal && s.modal.kind === "sheet") {
                    closeModal();
                }
                s.sheetOpen = false;
                renderDetail(Date.now());
            }
        };

        const syncScroll = function () {
            if (s.scroller) {
                s.scroller.sync();
            }
        };

        let lastPhaseKey = "";
        const tick = function () {
            if (s.destroyed || !s.visible) {
                return;
            }
            const now = Date.now();
            s.ticks++;
            refs.clock.textContent = clockText(now);

            Array.prototype.forEach.call(root.querySelectorAll("[data-countdown]"), function (el) {
                const at = Number(el.getAttribute("data-countdown"));
                const left = at - now;
                el.textContent = left <= 0 ? "LIVE" : countdownText(left);
                el.className = el.className.replace(/ is-final/g, "") + (left > 0 && left < MINUTE ? " is-final" : "");
            });
            Array.prototype.forEach.call(root.querySelectorAll("[data-relative]"), function (el) {
                el.textContent = relativeText(Number(el.getAttribute("data-relative")) - now);
            });
            Array.prototype.forEach.call(root.querySelectorAll("[data-fill]"), function (el) {
                const range = el.getAttribute("data-fill").split(":");
                el.style.width = fillPercent(Number(range[0]), Number(range[1]), now) + "%";
            });

            // Re-render when a race changes phase (registration closed, race started...).
            const phaseKey = s.races.map(function (r) { return phaseOf(r, now) + (bucketOf(r, now).key); }).join(",");
            if (phaseKey !== lastPhaseKey) {
                lastPhaseKey = phaseKey;
                if (!s.loading && s.view !== "results") {
                    renderAll();
                }
            }
            measure();
            // Gameface lays out after our render; re-measure the hand-made scrollbar.
            syncScroll();
        };

        // ------------------------------------------------------------ events

        const select = function (id) {
            s.selectedId = id;
            const now = Date.now();
            if (s.wide) {
                // Update only what shows the selection: the list's highlight and the panel.
                Array.prototype.forEach.call(refs.list.querySelectorAll(".is-selected"), function (el) {
                    el.className = el.className.replace(/ is-selected/g, "");
                });
                Array.prototype.forEach.call(refs.list.querySelectorAll('[data-id="' + id + '"]'), function (el) {
                    if (el.getAttribute("data-action") === "select") {
                        el.className += " is-selected";
                    }
                });
                renderDetail(now);
            } else {
                s.sheetOpen = true;
                if (s.modal && s.modal.kind === "sheet") {
                    s.modal = null;
                }
                renderDetail(now);
            }
        };

        const moveSelection = function (delta) {
            const now = Date.now();
            const races = upcoming(now).filter(function (r) { return passesFilters(r, now); });
            if (!races.length) {
                return;
            }
            const current = (detailRace(now) || {}).id;
            let idx = -1;
            races.forEach(function (r, i) {
                if (r.id === current) {
                    idx = i;
                }
            });
            const next = races[Math.max(0, Math.min(races.length - 1, idx + delta))];
            select(next.id);
            const el = refs.list.querySelector('.dp-row[data-id="' + next.id + '"]');
            if (el && el.scrollIntoView) {
                el.scrollIntoView({ block: "nearest" });
            }
        };

        const moveResultSelection = function (delta) {
            if (!s.results.length) {
                return;
            }
            let index = -1;
            s.results.forEach(function (result, i) {
                if (result.id === s.selectedResultId) {
                    index = i;
                }
            });
            const next = s.results[Math.max(0, Math.min(s.results.length - 1, index + delta))];
            if (!next) {
                return;
            }
            openResult(next.id);
            const el = refs.list.querySelector('.dp-result[data-id="' + next.id + '"]');
            if (el && el.scrollIntoView) {
                el.scrollIntoView({ block: "nearest" });
            }
        };

        const onClick = function (event) {
            if (s.padActive && !s.padClicking) {
                clearPad();
            }
            let el = event.target;
            while (el && el !== root && !(el.getAttribute && el.getAttribute("data-action"))) {
                el = el.parentNode;
            }
            if (!el || el === root || /(^| )is-disabled( |$)/.test(el.className || "")) {
                return;
            }
            const action = el.getAttribute("data-action");
            const id = el.getAttribute("data-id");
            const value = el.getAttribute("data-value");
            if (el.tagName === "A") {
                event.preventDefault();
            }

            if (action === "select") {
                select(id);
            } else if (action === "refresh") {
                refresh();
            } else if (action === "diagnostics") {
                copyDiagnostics();
            } else if (action === "close") {
                if (opts.onClose) {
                    opts.onClose();
                }
            } else if (action === "auth") {
                openLogin();
            } else if (action === "steam-login") {
                steamLogin();
            } else if (action === "steam-cancel") {
                api("POST", "/auth/steam-login/cancel").then(function (res) {
                    s.auth = res.data || s.auth;
                    renderLogin();
                }).catch(function () {});
            } else if (action === "open-login") {
                startLogin();
            } else if (action === "sign-out") {
                signOut();
            } else if (action === "view") {
                s.view = value === "series" ? "series" : value === "results" ? "results" : "timeline";
                remember();
                renderAll();
            } else if (action === "result") {
                openResult(id);
            } else if (action === "results-more") {
                if (s.resultsNextPage) {
                    loadResults(s.resultsNextPage, true);
                }
            } else if (action === "results-retry" || action === "results-refresh") {
                loadResults(1);
            } else if (action === "result-retry") {
                loadClassification(id);
            } else if (action === "result-standings") {
                if (s.showStandings) {
                    s.showStandings = false;
                    renderResultsView();
                } else {
                    loadStandings(id);
                }
            } else if (action === "filter") {
                s.filter = value;
                remember();
                renderFilters(Date.now());
                renderList(Date.now());
            } else if (action === "class") {
                s.classFilter = value || "";
                remember();
                renderFilters(Date.now());
                renderList(Date.now());
            } else if (action === "clear-filters") {
                s.filter = "all";
                s.classFilter = "";
                remember();
                renderFilters(Date.now());
                renderList(Date.now());
            } else if (action === "register") {
                const race = findRace(id);
                if (race) {
                    if (s.modal && s.modal.kind === "sheet") {
                        closeModal();
                        s.sheetOpen = false;
                    }
                    openRegister(race);
                }
            } else if (action === "withdraw") {
                const race = findRace(id);
                if (race) {
                    if (s.modal && s.modal.kind === "sheet") {
                        closeModal();
                        s.sheetOpen = false;
                    }
                    openWithdraw(race);
                }
            } else if (action === "join") {
                const race = findRace(id);
                const server = race && (value === "race"
                    ? raceServerOf(race)
                    : practiceOf(race)[Number(String(value).split(":")[1]) || 0]);
                if (server) {
                    if (s.modal && s.modal.kind === "sheet") {
                        closeModal();
                        s.sheetOpen = false;
                    }
                    joinServer(server, value === "race" ? "race" : "practice");
                }
            } else if (action === "pick-car") {
                if (s.modal && s.modal.kind === "car") {
                    s.modal.carId = id;
                    renderCarModal();
                }
            } else if (action === "confirm-register") {
                if (s.modal && s.modal.kind === "car") {
                    const m = s.modal;
                    closeModal();
                    register(m.race, m.carId);
                }
            } else if (action === "confirm-withdraw") {
                if (s.modal && s.modal.kind === "withdraw") {
                    const race = s.modal.race;
                    closeModal();
                    withdraw(race);
                }
            } else if (action === "modal-cancel" || action === "sheet-close") {
                closeModal();
                s.sheetOpen = false;
            }
        };

        const onKey = function (event) {
            if (!s.visible) {
                return;
            }
            const key = event.key;
            if (key === "Escape" || event.keyCode === 27) {
                if (s.modal) {
                    closeModal();
                    s.sheetOpen = false;
                    event.preventDefault();
                }
                return;
            }
            // Arrow keys and letters also drive the car in game: browser only.
            if (env !== "browser" || (s.modal && s.modal.kind !== "sheet")) {
                return;
            }
            const target = event.target;
            if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) {
                return;
            }
            if (key === "ArrowDown" || key === "j") {
                if (s.view === "results") {
                    moveResultSelection(1);
                } else {
                    moveSelection(1);
                }
                event.preventDefault();
            } else if (key === "ArrowUp" || key === "k") {
                if (s.view === "results") {
                    moveResultSelection(-1);
                } else {
                    moveSelection(-1);
                }
                event.preventDefault();
            } else if (key === "Enter") {
                if (s.view === "results") {
                    if (s.selectedResultId) {
                        openResult(s.selectedResultId);
                        event.preventDefault();
                    }
                    return;
                }
                const race = detailRace(Date.now());
                if (race) {
                    const phase = phaseOf(race, Date.now());
                    if (phase === "open") {
                        openRegister(race);
                    } else if (phase === "registered") {
                        openWithdraw(race);
                    }
                    event.preventDefault();
                }
            } else if (key === "1" || key === "2" || key === "3") {
                s.view = key === "2" ? "series" : key === "3" ? "results" : "timeline";
                remember();
                renderAll();
            } else if (key === "r" || key === "R") {
                refresh();
            }
        };

        // ---------------------------------------------------- controller input
        //
        // AC EVO's own menus move with a controller, but an app page only receives the
        // pointer. Poll the standard Gamepad API while the portal is visible and drive the
        // same click handlers the mouse uses. The ring appears only after a pad button has
        // been pressed, so mouse players never see it; without the API this is a no-op.

        const padClass = function (el, on) {
            let cls = " " + String(el.className || "").replace(/\s+/g, " ") + " ";
            if (on) {
                if (cls.indexOf(" is-pad-focus ") < 0) {
                    cls += "is-pad-focus ";
                }
            } else {
                cls = cls.replace(" is-pad-focus ", " ");
            }
            el.className = cls.replace(/^\s+|\s+$/g, "");
        };

        const padInsideModal = function (el) {
            let node = el;
            while (node && node !== root) {
                if (node === refs.modal) {
                    return true;
                }
                node = node.parentNode;
            }
            return false;
        };

        const padHidden = function (el) {
            let node = el;
            while (node && node !== root) {
                const cls = " " + String(node.className || "") + " ";
                if (cls.indexOf(" is-hidden ") >= 0 || cls.indexOf(" is-disabled ") >= 0) {
                    return true;
                }
                node = node.parentNode;
            }
            return false;
        };

        const padHasClass = function (el, name) {
            return (" " + String(el.className || "") + " ").indexOf(" " + name + " ") >= 0;
        };

        /** First pad input starts on the race list, not on the sign-in button. */
        const padStartIndex = function (targets) {
            for (let i = 0; i < targets.length; i++) {
                const el = targets[i];
                const parent = el.parentNode;
                if (padHasClass(el, "dp-row") || padHasClass(el, "dp-result") ||
                    (parent && (padHasClass(parent, "dp-row") || padHasClass(parent, "dp-result")))) {
                    return i;
                }
            }
            return 0;
        };

        const padTargets = function () {
            const scope = s.modal ? refs.modalBox : root;
            const nodes = scope.querySelectorAll("[data-action]");
            const list = [];
            for (let i = 0; i < nodes.length; i++) {
                const el = nodes[i];
                if (padHidden(el) || (!s.modal && padInsideModal(el))) {
                    continue;
                }
                list.push(el);
            }
            return list;
        };

        const clearPad = function () {
            const targets = padTargets();
            for (let i = 0; i < targets.length; i++) {
                padClass(targets[i], false);
            }
            s.padActive = false;
        };

        const paintPad = function () {
            const targets = padTargets();
            let i;
            for (i = 0; i < targets.length; i++) {
                padClass(targets[i], false);
            }
            if (!targets.length) {
                s.padIndex = 0;
                return;
            }
            if (s.padIndex >= targets.length) {
                s.padIndex = 0;
            }
            if (s.padIndex < 0) {
                s.padIndex = targets.length - 1;
            }
            padClass(targets[s.padIndex], true);
        };

        const padMove = function (delta) {
            const targets = padTargets();
            if (!targets.length) {
                return;
            }
            s.padUsed = true;
            if (!s.padActive) {
                s.padIndex = padStartIndex(targets);
                s.padActive = true;
            }
            s.padIndex = (s.padIndex + delta + targets.length) % targets.length;
            paintPad();
        };

        const padPress = function () {
            const targets = padTargets();
            if (!targets.length) {
                return;
            }
            s.padUsed = true;
            if (!s.padActive) {
                s.padIndex = padStartIndex(targets);
                s.padActive = true;
                paintPad();
                return;
            }
            s.padIndex = s.padIndex >= targets.length ? 0 : s.padIndex;
            // The click handler clears the ring for mouse users; a pad press must keep it.
            s.padClicking = true;
            targets[s.padIndex].click();
            s.padClicking = false;
        };

        const padBack = function () {
            s.padUsed = true;
            s.padActive = true;
            if (s.modal) {
                closeModal();
                s.sheetOpen = false;
            } else if (s.sheetOpen) {
                s.sheetOpen = false;
                renderDetail(Date.now());
            } else if (opts.onClose) {
                opts.onClose();
            }
        };

        const padConnected = function () {
            try {
                if (!window.navigator || typeof window.navigator.getGamepads !== "function") {
                    return null;
                }
                const pads = window.navigator.getGamepads();
                for (let i = 0; pads && i < pads.length; i++) {
                    if (pads[i]) {
                        return pads[i];
                    }
                }
            } catch (e) {
                // not exposed by this engine
            }
            return null;
        };

        const padButton = function (pad, index) {
            return Boolean(pad.buttons && pad.buttons[index] && pad.buttons[index].pressed);
        };

        const padAxis = function (pad, index) {
            return pad.axes && typeof pad.axes[index] === "number" ? pad.axes[index] : 0;
        };

        const pollPad = function () {
            if (s.destroyed || !s.visible) {
                return;
            }
            const pad = padConnected();
            if (!pad) {
                return;
            }
            if (!s.padSeen) {
                s.padSeen = true;
                log("controller navigation on (" + String(pad.id || "gamepad") + ")");
            }
            const now = Date.now();
            const dirs = [
                ["up", padButton(pad, 12) || padAxis(pad, 1) < -PAD_DEADZONE, -1],
                ["down", padButton(pad, 13) || padAxis(pad, 1) > PAD_DEADZONE, 1],
                ["left", padButton(pad, 14) || padAxis(pad, 0) < -PAD_DEADZONE, -1],
                ["right", padButton(pad, 15) || padAxis(pad, 0) > PAD_DEADZONE, 1]
            ];
            for (let i = 0; i < dirs.length; i++) {
                const name = dirs[i][0];
                if (dirs[i][1]) {
                    if (!s.padDown[name] || now >= s.padNext[name]) {
                        s.padDown[name] = true;
                        s.padNext[name] = now + (s.padNext[name] ? PAD_REPEAT_RATE_MS : PAD_REPEAT_DELAY_MS);
                        padMove(dirs[i][2]);
                    }
                } else {
                    s.padDown[name] = false;
                    s.padNext[name] = 0;
                }
            }
            const confirm = padButton(pad, 0);
            if (confirm && !s.padConfirm) {
                padPress();
            }
            s.padConfirm = confirm;
            const back = padButton(pad, 1);
            if (back && !s.padBack) {
                padBack();
            }
            s.padBack = back;
            if (s.padActive) {
                paintPad();
            }
        };

        listen(root, "click", onClick);
        listen(document, "keydown", onKey);
        if (env === "browser") {
            listen(window, "resize", measure);
        }

        if (transport.onStatus) {
            let wasOffline = false;
            s.unsubscribe = transport.onStatus(function (status) {
                s.conn = status;
                renderTop();
                if (status === "offline") {
                    wasOffline = true;
                }
                // Back after an outage (offline -> connecting -> online): fetch afresh.
                if (status === "online" && wasOffline) {
                    wasOffline = false;
                    refresh();
                } else if (status === "offline" && s.races.length === 0) {
                    s.loadError = s.loadError || "Companion server is offline";
                    s.loading = false;
                    renderList(Date.now());
                }
            });
        }

        if (opts.scroller) {
            s.scroller = opts.scroller({ body: refs.scroll, track: refs.track, thumb: refs.thumb });
            if (s.scroller) {
                // Part of the base class list, so layout changes (wide/narrow) keep it.
                shellBase += " dp-manual-scroll";
                shell.className = shellBase;
            }
        }

        renderAll();
        measure();
        tick();
        refresh();

        // A transport whose reads are local (the in-game file bridge) can afford to poll
        // often; over HTTP the server is asked less, and the login dialog polls faster.
        const cheap = Boolean(transport.cheapReads);
        let authTicks = 0;
        s.timers.push(setInterval(tick, TICK_MS));
        if (env === "game" && opts.controller !== false) {
            // Menus only (see the adapter): the same pad also drives the car over the HUD.
            s.timers.push(setInterval(pollPad, PAD_POLL_MS));
        }
        s.timers.push(setInterval(function () {
            if (s.visible) {
                loadEvents(true);
            }
        }, cheap ? 5000 : EVENTS_REFRESH_MS));
        s.timers.push(setInterval(function () {
            authTicks++;
            const waiting = s.modal && s.modal.kind === "login";
            if (waiting || cheap || authTicks * 2000 >= AUTH_REFRESH_MS) {
                authTicks = 0;
                loadAuth();
            }
        }, 2000));

        return {
            refresh: refresh,
            /** Pause the clock while hidden; catch up when shown again. */
            visible: function (on) {
                s.visible = Boolean(on);
                if (s.visible) {
                    tick();
                    loadEvents(true);
                }
            },
            destroy: function () {
                s.destroyed = true;
                s.timers.forEach(function (id) {
                    clearInterval(id);
                });
                s.listeners.forEach(function (off) {
                    off();
                });
                if (s.unsubscribe) {
                    s.unsubscribe();
                }
                if (s.scroller) {
                    s.scroller.detach();
                }
                root.innerHTML = "";
            }
        };
    };

    window.DailyPortal = {
        VERSION: "0.6.0",
        mount: mount,
        httpTransport: httpTransport,
        // exposed for tests
        _phaseOf: phaseOf,
        _bucketOf: bucketOf,
        _countdownText: countdownText,
        _relativeText: relativeText
    };
})();
