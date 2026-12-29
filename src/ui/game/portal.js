/*
 * ACE Daily Portal, in game. Loaded on every UI page by our package (the boot line in
 * cohtml.js, or the tag in menu.html). On the main menu: a small chip with your next race,
 * and the full portal, opened from the chip or the game's own Racing > DAILY RACING PORTAL tile.
 * On the other menus and in a session: race alerts. While driving: a countdown to your next race.
 * The game shows one page at a time, so what was already announced is kept in localStorage.
 *
 * Coherent Gameface rules: plain functions (no classes, no `this`), flexbox only (no grid /
 * gap), no Intl, no text-transform, no overflow scrolling.
 *
 * Talking to the companion (see src/server/bridge.ts):
 *   in   dailyportal-live/bridge.json: heartbeat, snapshot (races, sign-in) and answers
 *   out  requests under "dailyportal.outbox" in the game's STORAGE, which the engine saves
 *        to ui_storage.uistorage; in a browser preview, POST /dev/outbox instead.
 *
 * Race-server passwords are never shown: the join string carries them to the game.
 */
(function () {
    "use strict";

    var LOG = "[DailyPortal]";
    var BRIDGE_URL = "dailyportal-live/bridge.json";
    var OUTBOX_KEY = "dailyportal.outbox";
    var MENU_PAGE = "menu.html";        // the chip and the portal
    var HUD_PAGE = "hud.html";          // driving
    var SESSION_PAGES = { "hud.html": true, "ingame.html": true };
    var PAGES = {
        "menu.html": true, "multiplayer.html": true, "singleplayer.html": true, "vehicles.html": true,
        "settings.html": true, "drivercenter.html": true, "gallery.html": true, "drivingacademy.html": true,
        "partshop.html": true, "paintshop.html": true, "hud.html": true, "ingame.html": true
    };
    var JOIN_PAGES = { "menu.html": true, "multiplayer.html": true };
    var POLL_MS = 1000;
    var POLL_BUSY_MS = 250;
    var POLL_SESSION_MS = 5000;         // go easy on the game while driving
    var ALERT_MAX_AGE_MS = 120000;
    var ALERT_MS = 10000;
    var ALERT_JOIN_MS = 30000;          // the one with a JOIN button stays longer
    var ALERTS_KEY = "dailyportal.alerted";
    var JOINED_KEY = "dailyportal.joined";
    var SOON_MS = 600000;
    var SILENT_MS = 12000;
    var REQUEST_TIMEOUT_MS = 25000;
    var LIST_MAX = 14;
    var CARS_ROOMY = 18;    // with more cars than this, the picker's rows get tighter

    var current = document.currentScript;
    var via = (current && current.getAttribute("data-via")) || "unknown";

    if (window.DailyPortal) {
        console.log(LOG + " also reached through " + via);
        return;
    }

    var page = (current && current.getAttribute("data-page")) ||
        String(window.location.pathname || "").split("/").pop();
    var log = function (text) { console.log(LOG + " " + text); };
    var preview = /^https?:/.test(String(window.location.protocol || ""));

    var st = {
        page: page,
        doc: null,
        written: 0,
        root: null,
        open: false,
        chip: null,
        next: null,         // the countdown while driving
        alertBox: null,
        alerts: [],         // { id, kind, raceId, title, body, until }
        alerted: {},        // event id -> when shown; also in localStorage, which may not work
        view: "detail",     // detail | cars | confirm-withdraw (inside the portal)
        raceId: null,
        form: null,         // { raceId, cars, selectedCarId }
        carId: null,
        busy: "",
        busyAction: null,   // the button that started it, which shows the progress
        pressed: null,
        toast: null,        // { text, tone, until }
        pending: {},
        outbox: [],
        counter: 0,
        drawn: {},          // what each root shows now, see draw()
        ticks: {}           // the countdowns in each root: [{ node, at }]
    };
    window.DailyPortal = st;

    log("loaded on " + page + " through " + via);
    if (!PAGES[page]) { return; }

    // ------------------------------------------------------------------ kept between pages

    var recall = function (key, fallback) {
        try {
            var text = window.localStorage.getItem(key);
            return text ? JSON.parse(text) : fallback;
        } catch (e) {
            return fallback;
        }
    };
    var remember = function (key, value) {
        try {
            if (value === null) { window.localStorage.removeItem(key); }
            else { window.localStorage.setItem(key, JSON.stringify(value)); }
        } catch (e) {
            log("could not store " + key + ": " + e);
        }
    };

    // Back on the main menu, you have left whatever server you joined.
    if (page === MENU_PAGE) { remember(JOINED_KEY, null); }
    var joinedRace = recall(JOINED_KEY, null);

    // ------------------------------------------------------------------ transport

    var storage = function () {
        var s = window.STORAGE;
        return s && typeof s.get === "function" && typeof s.set === "function" && typeof s.save === "function" ? s : null;
    };

    /**
     * STORAGE.save writes every key back to ui_storage.uistorage. Before the engine has
     * filled the container, a save would replace the player's settings with our key alone,
     * so we only write once it holds something.
     */
    var storageReady = function () {
        var s = storage();
        return Boolean(s) && s.size > 0;
    };

    var writeOutbox = function () {
        if (preview) {
            var xhr = new XMLHttpRequest();
            xhr.open("POST", "/dev/outbox", true);
            xhr.setRequestHeader("Content-Type", "application/json");
            xhr.send(JSON.stringify({ requests: st.outbox }));
            return true;
        }
        if (!storageReady()) { return false; }
        var s = storage();
        s.set(OUTBOX_KEY, { requests: st.outbox });
        try {
            var p = s.save(OUTBOX_KEY);
            if (p && typeof p.catch === "function") { p.catch(function () { return null; }); }
        } catch (e) {
            log("outbox save failed: " + e);
        }
        return true;
    };

    var online = function () {
        return Boolean(st.doc) && Date.now() - st.written < SILENT_MS;
    };

    /** A request to the companion's API; resolves with the response body's data. */
    var api = function (method, path, body) {
        return new Promise(function (resolve, reject) {
            if (!online()) {
                reject(new Error("The companion app is not running on this PC."));
                return;
            }
            st.counter += 1;
            var id = String(Date.now()) + "-" + st.counter;
            var timer = setTimeout(function () {
                delete st.pending[id];
                st.outbox = st.outbox.filter(function (r) { return r.id !== id; });
                writeOutbox();
                reject(new Error("The companion did not answer in time."));
            }, REQUEST_TIMEOUT_MS);
            st.pending[id] = { resolve: resolve, reject: reject, timer: timer };
            st.outbox.push({ id: id, method: method, path: path, body: body, t: Date.now() });
            if (!writeOutbox()) {
                clearTimeout(timer);
                delete st.pending[id];
                st.outbox = st.outbox.filter(function (r) { return r.id !== id; });
                reject(new Error("The game's storage is not ready yet. Try again in a moment."));
                return;
            }
            log(method + " " + path);
            schedulePoll(POLL_BUSY_MS);
        });
    };

    var onDocument = function (doc) {
        if (!doc || doc.server !== "ace-daily-portal") { return; }
        var first = !st.doc;
        st.doc = doc;
        st.written = doc.written || 0;
        if (first) {
            var races = doc.snapshot && doc.snapshot.races && doc.snapshot.races.data;
            log("companion online, " + (races ? races.length : 0) + " races");
        }
        var answers = doc.responses || {};
        var answered = false;
        Object.keys(st.pending).forEach(function (id) {
            var answer = answers[id];
            if (!answer) { return; }
            answered = true;
            var p = st.pending[id];
            delete st.pending[id];
            clearTimeout(p.timer);
            var b = answer.body;
            if (!b || b.success === false) {
                p.reject(new Error((b && b.error) || "Request failed (" + answer.status + ")"));
            } else {
                p.resolve(b.data);
            }
        });
        if (answered) {
            st.outbox = st.outbox.filter(function (r) { return st.pending[r.id]; });
            writeOutbox();
        }
    };

    var pollTimer = 0;
    var polling = false;
    var poll = function () {
        pollTimer = 0;
        if (polling) { return; }
        polling = true;
        var xhr = new XMLHttpRequest();
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            polling = false;
            if ((xhr.status === 200 || xhr.status === 0) && xhr.responseText) {
                try {
                    onDocument(JSON.parse(xhr.responseText));
                } catch (e) {
                    // caught mid-write: the next read gets the whole file
                }
                takeAlerts();
            }
            render();
            schedulePoll(Object.keys(st.pending).length ? POLL_BUSY_MS : SESSION_PAGES[page] ? POLL_SESSION_MS : POLL_MS);
        };
        try {
            xhr.open("GET", BRIDGE_URL, true);
            xhr.send();
        } catch (e) {
            polling = false;
            schedulePoll(POLL_MS);
        }
    };
    var schedulePoll = function (ms) {
        if (pollTimer) { clearTimeout(pollTimer); }
        pollTimer = setTimeout(poll, ms);
    };

    // ------------------------------------------------------------------ joining
    //
    // AC EVO joins a server from outside the server list with this event (seen in the game
    // log when acevo.gg pushes a join): the menu opens the server list on that server with
    // its password set. Only from the menus; in a session the player must leave first.

    var joinServer = function (server, raceId) {
        var target = String((server && server.join) || "").replace(/^join:/, "");
        if (!/^[\w.-]+:\d+\|/.test(target)) {
            toast("That server has no join details yet.", "error");
            return;
        }
        if (!JOIN_PAGES[page]) {
            toast("Leave the session first.", "error");
            return;
        }
        if (!window.engine || typeof window.engine.trigger !== "function") {
            toast("Joining only works in the game.", "error");
            return;
        }
        log("joining " + target.replace(/\|.*/, "|***"));
        // On its own server, a race needs no countdown or alerts.
        remember(JOINED_KEY, raceId || null);
        window.engine.trigger("UIGameModeEvent", {
            command: "goto",
            parameters: ["multiplayer.html", "multiplayer/serverlist/" + target, "false", "true"]
        });
    };

    // ------------------------------------------------------------------ data helpers

    var snapshot = function () { return (st.doc && st.doc.snapshot) || {}; };
    var races = function () {
        var r = snapshot().races;
        return (r && r.data) || [];
    };
    var auth = function () { return snapshot().auth || { authenticated: false }; };
    var findRace = function (id) {
        var list = races();
        for (var i = 0; i < list.length; i++) { if (list[i].id === id) { return list[i]; } }
        return null;
    };
    var ends = function (r) { return Date.parse(r.startTime) + (r.durationMinutes || 0) * 60000; };
    var upcoming = function () {
        var now = Date.now();
        return races().filter(function (r) { return r.status !== "finished" && ends(r) > now; })
            .sort(function (a, b) { return Date.parse(a.startTime) - Date.parse(b.startTime); });
    };
    var booked = function () {
        var list = upcoming();
        for (var i = 0; i < list.length; i++) { if (list[i].status === "registered") { return list[i]; } }
        return null;
    };

    var pad2 = function (n) { return n < 10 ? "0" + n : String(n); };
    var clock = function (iso) {
        var d = new Date(iso);
        return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    };
    var countdown = function (ms) {
        if (ms <= 0) { return "NOW"; }
        var s = Math.floor(ms / 1000);
        var h = Math.floor(s / 3600);
        var m = Math.floor((s % 3600) / 60);
        return (h > 0 ? h + ":" + pad2(m) : String(m)) + ":" + pad2(s % 60);
    };
    var startOf = function (r) { return Date.parse(r.startTime); };
    var trackOf = function (r) { return r.trackLayout ? r.track + " " + r.trackLayout : r.track; };

    var STATUS = {
        open: "OPEN",
        registered: "REGISTERED",
        scheduled: "SOON",
        closed: "CLOSED",
        in_progress: "LIVE",
        finished: "DONE"
    };

    // ------------------------------------------------------------------ actions

    var toast = function (text, tone) {
        if (!st.root) {     // no portal on this page: say it as an alert
            st.alerts.push({ id: "toast-" + Date.now(), kind: tone || "info", title: text, body: "", until: Date.now() + ALERT_MS });
            render();
            return;
        }
        st.toast = { text: text, tone: tone || "info", until: Date.now() + 5000 };
        render();
    };

    var run = function (label, promise, done) {
        st.busy = label;
        st.busyAction = st.pressed;
        render();
        promise.then(function (data) {
            st.busy = "";
            st.busyAction = null;
            if (done) { done(data); }
            render();
        }, function (err) {
            st.busy = "";
            st.busyAction = null;
            toast(err.message || String(err), "error");
        });
    };

    var openCars = function (race) {
        if (st.form && st.form.raceId === race.id) {
            st.view = "cars";
            render();
            return;
        }
        run("LOADING CARS…", api("GET", "/api/daily-races/" + encodeURIComponent(race.id) + "/register-form"), function (form) {
            st.form = { raceId: race.id, cars: form.cars || [], selectedCarId: form.selectedCarId };
            st.carId = form.selectedCarId || (form.cars && form.cars[0] && form.cars[0].id) || null;
            st.view = "cars";
        });
    };

    var register = function (race) {
        run("REGISTERING…", api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/register", { carId: st.carId }), function () {
            st.form = null;
            st.view = "detail";
            toast("You're registered. See you on the grid.", "success");
        });
    };

    var withdraw = function (race) {
        run("WITHDRAWING…", api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/withdraw"), function () {
            st.view = "detail";
            toast("You've withdrawn from this race.", "info");
        });
    };

    var signIn = function () {
        run("OPENING STEAM…", api("POST", "/auth/steam-login"), function () {
            toast("Finish signing in in the window that opened on your desktop.", "info");
        });
    };

    var defaultRace = function () {
        var mine = booked();
        if (mine) { return mine.id; }
        var list = upcoming();
        for (var i = 0; i < list.length; i++) { if (list[i].status === "open") { return list[i].id; } }
        return list.length ? list[0].id : null;
    };

    var openPortal = function () {
        st.open = true;
        if (!st.raceId || !findRace(st.raceId)) { st.raceId = defaultRace(); }
        st.view = "detail";
        render();
    };

    var handle = function (action, value) {
        var race = findRace(st.raceId);
        if (action === "open-portal") { openPortal(); return; }
        else if (action === "close") { st.open = false; }
        else if (action === "alert-close") { dropAlert(value); }
        else if (action === "alert-open") {
            openPortal();
            if (findRace(value)) { st.raceId = value; }
            st.alerts = st.alerts.filter(function (a) { return a.raceId !== value; });
        }
        else if (action === "select") { st.raceId = value; st.view = "detail"; }
        else if (action === "back") { st.view = "detail"; }
        else if (action === "book" && race) { openCars(race); }
        else if (action === "car") { st.carId = value; }
        else if (action === "confirm-book" && race) { register(race); }
        else if (action === "withdraw") { st.view = "confirm-withdraw"; }
        else if (action === "confirm-withdraw" && race) { withdraw(race); }
        else if (action === "sign-in") { signIn(); }
        else if (action === "join-race") {
            var target = findRace(value) || race;
            if (target) { joinServer(target.raceServer, target.id); }
        }
        else if (action === "join-practice" && race) { joinServer((race.practiceServers || [])[Number(value)]); }
        render();
    };

    // ------------------------------------------------------------------ alerts
    //
    // The companion decides what is worth announcing (src/server/notifications.ts) and keeps
    // each event in the snapshot for two minutes; every page shows the ones not shown yet.

    /** The game's own UI sounds, as its components play them. */
    var sound = function (type) {
        if (!window.engine || typeof window.engine.trigger !== "function") { return; }
        var command = "UIAudioRequestAudioEvent";
        try { window.engine.trigger("OnUICommand", command, { type: type, __Type: command }); } catch (e) { log("sound failed: " + e); }
    };

    /**
     * While driving, use the game's own notification panel, as its "vehicle refuelled" does.
     * Its handler is not ours to rely on, so check that the message arrived and draw our own if not.
     */
    var showNative = function (alert) {
        var panel = document.querySelector("ks-notificationpanel");
        if (page !== HUD_PAGE || !panel || !window.engine) { return false; }
        try {
            window.engine.trigger("UINotification", {
                type: "UIInternalNotification_Simple",
                priority: "UINotificationPriorityType_High",
                extra: alert.title + " ",
                value: alert.body,
                time_to_hide: ALERT_MS
            });
        } catch (e) {
            log("the game's notification failed: " + e);
            return false;
        }
        setTimeout(function () {
            var arrived = String(panel.textContent || "").indexOf(alert.body) >= 0;
            log("alert " + alert.id + (arrived ? " shown by the game" : " not shown by the game, drawing it"));
            if (!arrived) { st.alerts.push(alert); render(); }
        }, 700);
        return true;
    };

    var dropAlert = function (id) {
        st.alerts = st.alerts.filter(function (a) { return a.id !== id; });
    };

    var takeAlerts = function () {
        var events = (snapshot().notifications || {}).events || [];
        var now = Date.now();
        var seen = recall(ALERTS_KEY, {});
        Object.keys(st.alerted).forEach(function (id) { seen[id] = st.alerted[id]; });
        var fresh = events.filter(function (e) { return e && e.id && !seen[e.id] && now - e.at < ALERT_MAX_AGE_MS; });
        if (!fresh.length) { return; }
        Object.keys(seen).forEach(function (id) { if (now - seen[id] > 2 * ALERT_MAX_AGE_MS) { delete seen[id]; } });
        fresh.forEach(function (e) {
            // Not a distraction worth having in a session; it is still news back in the menus.
            if (e.kind === "registration-open" && SESSION_PAGES[page]) { return; }
            seen[e.id] = now;
            if (joinedRace && e.raceId === joinedRace) { return; }
            var race = findRace(e.raceId);
            var alert = {
                id: e.id, kind: e.kind, raceId: e.raceId, title: e.title,
                body: e.kind === "server-open" && race ? race.series + " · " + trackOf(race) : e.body,
                until: now + (e.kind === "server-open" ? ALERT_JOIN_MS : ALERT_MS)
            };
            log("alert " + e.id);
            if (e.kind === "server-open") { sound("GUI_CONFIRM"); }
            else if (e.kind === "starting") { sound("GUI_WARNING"); }
            if (!showNative(alert)) { st.alerts.push(alert); }
        });
        st.alerted = seen;
        remember(ALERTS_KEY, seen);
    };

    // ------------------------------------------------------------------ rendering

    var el = function (tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) { node.className = cls; }
        if (text !== undefined && text !== null) { node.textContent = String(text); }
        return node;
    };
    var button = function (label, action, value, cls) {
        var busy = st.busy && st.busyAction === action;
        var b = el("div", "dp-btn " + (cls || "") + (busy ? " is-busy" : st.busy ? " is-idle" : ""), busy ? st.busy : label);
        b.setAttribute("data-action", action);
        if (value !== undefined) { b.setAttribute("data-value", value); }
        return b;
    };
    var tag = function (status) {
        return el("div", "dp-tag dp-tag--" + status, STATUS[status] || status);
    };
    /** A countdown that draw() keeps current without rebuilding what is around it. */
    var ticking = function (root, cls, at, now) {
        var node = el("div", cls, countdown(at - now));
        st.ticks[root].push({ node: node, at: at });
        return node;
    };
    var fact = function (parent, label, value) {
        if (!value && value !== 0) { return; }
        var f = el("div", "dp-fact");
        f.appendChild(el("div", "dp-label", label));
        f.appendChild(el("div", "dp-fact-value", value));
        parent.appendChild(f);
    };

    var rating = function (label, value, rank) {
        var node = el("div", "dp-rating");
        node.appendChild(el("div", "dp-rating-label", label));
        node.appendChild(el("div", "", value));
        if (rank) { node.appendChild(el("div", "dp-rank dp-rank--" + String(rank).toLowerCase(), rank)); }
        return node;
    };

    var userEl = function () {
        var a = auth();
        var user = el("div", "dp-user");
        if (!a.authenticated) { return user; }
        var r = a.ratings || {};
        var grid = r.grid !== null && r.grid !== undefined;
        var safety = r.safety !== null && r.safety !== undefined;
        if (a.username || (!grid && !safety)) { user.appendChild(el("div", "dp-username", a.username || "SIGNED IN")); }
        if (grid) { user.appendChild(rating("GRID", r.grid, r.gridRank)); }
        if (safety) { user.appendChild(rating("SAFETY", Number(r.safety).toFixed(1))); }
        return user;
    };

    var banners = function (root) {
        if (!online()) {
            root.appendChild(el("div", "dp-banner dp-banner--warn", "The companion app is not running (last seen " + clock(new Date(st.written).toISOString()) + ")."));
        }
        var snap = snapshot();
        if (snap.races && snap.races.stale) {
            root.appendChild(el("div", "dp-banner dp-banner--warn", "acevo.gg has changed: the race list can't be read right now."));
        }
        var companion = snap.companion || {};
        if (companion.update && companion.update.latest) {
            root.appendChild(el("div", "dp-banner",
                "Version " + companion.update.latest +
                " is available. To install it, right-click the companion's icon by the Windows clock."));
        }
    };

    var renderList = function (root, now) {
        var list = el("div", "dp-list");
        var all = upcoming();
        var items = all.slice(0, LIST_MAX);
        var day = new Date(now).toDateString();
        var next = new Date(now);
        next.setDate(next.getDate() + 1);
        root.appendChild(el("div", "dp-col-title", "UP NEXT"));
        items.forEach(function (r) {
            // Races on a later day get a heading; one already running stays under UP NEXT.
            var d = new Date(r.startTime);
            if (d.getTime() > now && d.toDateString() !== day) {
                day = d.toDateString();
                list.appendChild(el("div", "dp-col-title dp-col-title--day",
                    day === next.toDateString() ? "TOMORROW" : pad2(d.getDate()) + "/" + pad2(d.getMonth() + 1)));
            }
            var row = el("div", "dp-row" + (r.id === st.raceId ? " is-selected" : ""));
            row.setAttribute("data-action", "select");
            row.setAttribute("data-value", r.id);
            row.appendChild(el("div", "dp-time", clock(r.startTime)));
            var info = el("div", "dp-info");
            info.appendChild(el("div", "dp-series", r.series));
            info.appendChild(el("div", "dp-sub", trackOf(r)));
            row.appendChild(info);
            row.appendChild(el("div", "dp-count", r.registeredCount + (r.maxEntries ? "/" + r.maxEntries : "")));
            row.appendChild(tag(r.status));
            list.appendChild(row);
        });
        if (!items.length) { list.appendChild(el("div", "dp-note", "No upcoming races.")); }
        if (all.length > items.length) { list.appendChild(el("div", "dp-note", "+ " + (all.length - items.length) + " later")); }
        root.appendChild(list);
    };

    var renderSessions = function (root, race) {
        var s = race.sessions || {};
        var box = el("div", "dp-sessions");
        var add = function (label, length, cls) {
            if (!length) { return; }
            var node = el("div", "dp-session " + (cls || ""));
            node.appendChild(el("div", "dp-label", label));
            node.appendChild(el("div", "dp-session-value", length.value + " " + length.unit));
            box.appendChild(node);
        };
        add("PRACTICE", s.practice);
        add("QUALIFYING", s.qualifying);
        add("RACE", s.race);
        if (box.firstChild) { root.appendChild(box); }
    };

    /** What you can do about this race now, or why there is nothing to do. */
    var renderActions = function (root, race) {
        var actions = el("div", "dp-actions");
        var note = function (text) { actions.appendChild(el("div", "dp-note", text)); };
        if (race.status === "registered") {
            if (race.raceServer && race.raceServer.join) {
                actions.appendChild(button("JOIN RACE SERVER", "join-race", race.id, "dp-btn--primary dp-btn--lg"));
            } else if (race.raceServerOpensAt) {
                note("You're registered. The race server opens at " + clock(race.raceServerOpensAt) + ".");
            } else {
                note("You're registered. The race server appears here shortly before the start.");
            }
        } else if (race.status === "open") {
            actions.appendChild(auth().authenticated ? button("REGISTER FOR THIS RACE", "book", undefined, "dp-btn--primary dp-btn--lg")
                : button("SIGN IN WITH STEAM TO REGISTER", "sign-in", undefined, "dp-btn--primary dp-btn--lg"));
        } else if (race.status === "scheduled") {
            note("Registration opens at " + clock(race.registrationOpens) + ".");
        } else if (race.status === "closed") {
            note("Registration is closed.");
        } else if (race.status === "in_progress") {
            note("This race is under way.");
        }
        if (actions.firstChild) { root.appendChild(actions); }
    };

    /** The race's picture behind its title, when the companion has saved one for the game. */
    var cover = function (race, hero) {
        var pic = (snapshot().thumbs || {})[race.id];
        var node = el("div", "dp-cover" + (pic ? " has-pic" : ""));
        if (pic) {
            var img = el("div", "dp-cover-pic");
            img.style.backgroundImage = "url('" + pic + "')";
            node.appendChild(img);
            node.appendChild(el("div", "dp-cover-fade"));
        }
        node.appendChild(hero);
        return node;
    };

    var renderDetail = function (root, race, now) {
        var hero = el("div", "dp-dhero");
        var heroText = el("div", "dp-dhero-text");
        heroText.appendChild(tag(race.status));
        heroText.appendChild(el("div", "dp-detail-series", race.series));
        heroText.appendChild(el("div", "dp-detail-track", trackOf(race)));
        hero.appendChild(heroText);
        var when = el("div", "dp-dhero-when");
        if (startOf(race) > now) {
            when.appendChild(el("div", "dp-label", "STARTS IN"));
            when.appendChild(ticking("portal", "dp-dhero-count", startOf(race), now));
            when.appendChild(el("div", "dp-dhero-clock", "at " + clock(race.startTime)));
        } else {
            when.appendChild(el("div", "dp-label", "STARTED AT"));
            when.appendChild(el("div", "dp-dhero-count", clock(race.startTime)));
        }
        hero.appendChild(when);
        root.appendChild(cover(race, hero));

        renderSessions(root, race);
        renderActions(root, race);

        var facts = el("div", "dp-facts");
        fact(facts, "CLASS", race.carClass);
        fact(facts, "CONDITIONS", race.conditions);
        fact(facts, "DRIVERS", race.registeredCount + (race.maxEntries ? " of " + race.maxEntries : ""));
        root.appendChild(facts);
        if (race.description) { root.appendChild(el("div", "dp-desc", race.description)); }

        var practice = race.practiceServers || [];
        if (practice.length) {
            var box = el("div", "dp-servers");
            var head = el("div", "dp-servers-head");
            head.appendChild(el("div", "dp-label", "PRACTICE SERVERS"));
            head.appendChild(el("div", "dp-note", "Open to everyone, no registration needed"));
            box.appendChild(head);
            practice.forEach(function (p, i) {
                var line = el("div", "dp-server");
                line.appendChild(el("div", "dp-server-name", p.name || "Practice server " + (i + 1)));
                line.appendChild(button("JOIN", "join-practice", String(i)));
                box.appendChild(line);
            });
            root.appendChild(box);
        }

        // Kept away from the main action, so it isn't pressed by mistake.
        if (race.status === "registered") {
            var leave = el("div", "dp-actions");
            leave.appendChild(button("WITHDRAW FROM THIS RACE", "withdraw", undefined, "dp-btn--quiet"));
            root.appendChild(leave);
        }
    };

    /** The top of the screens reached from the race detail: a way back, and which race this is. */
    var renderStepHead = function (root, race, title) {
        var top = el("div", "dp-backrow");
        top.appendChild(button("‹ BACK TO RACE", "back"));
        root.appendChild(top);
        root.appendChild(el("div", "dp-label", race.series + " · " + trackOf(race) + " · " + clock(race.startTime)));
        root.appendChild(el("div", "dp-detail-series", title));
    };

    var renderCars = function (root, race) {
        renderStepHead(root, race, "Choose your car");
        var cars = (st.form && st.form.cars) || [];
        var list = el("div", "dp-cars" + (cars.length > CARS_ROOMY ? " dp-cars--dense" : ""));
        cars.forEach(function (c) {
            var row = el("div", "dp-car" + (c.id === st.carId ? " is-selected" : ""));
            row.setAttribute("data-action", "car");
            row.setAttribute("data-value", c.id);
            row.appendChild(el("div", "dp-car-mark"));
            row.appendChild(el("div", "dp-car-name", c.name));
            list.appendChild(row);
        });
        if (!cars.length) { list.appendChild(el("div", "dp-note", "acevo.gg offered no cars for this race.")); }
        root.appendChild(list);
        if (!cars.length) { return; }
        var actions = el("div", "dp-actions");
        actions.appendChild(button("CONFIRM REGISTRATION", "confirm-book", undefined, "dp-btn--primary dp-btn--lg"));
        root.appendChild(actions);
    };

    var renderConfirmWithdraw = function (root, race) {
        renderStepHead(root, race, "Withdraw from this race?");
        root.appendChild(el("div", "dp-desc", "You'll give up your spot on the grid. You can register again while registration is still open."));
        var actions = el("div", "dp-actions dp-actions--row");
        actions.appendChild(button("KEEP MY SPOT", "back", undefined, "dp-btn--lg"));
        actions.appendChild(button("YES, WITHDRAW", "confirm-withdraw", undefined, "dp-btn--primary dp-btn--lg"));
        root.appendChild(actions);
    };

    /** The small chip on the main menu: your next race, or how many are open. */
    var renderChip = function (root, now) {
        root.style.display = st.open ? "none" : "flex";
        root.setAttribute("data-action", "open-portal");
        var text = el("div", "dp-chip-text");
        var mine = st.doc ? booked() : null;
        text.appendChild(el("div", "dp-chip-label", mine ? "YOUR NEXT RACE" : "DAILY RACES"));
        if (!st.doc) {
            text.appendChild(el("div", "dp-chip-sub", "Waiting for the companion…"));
        } else if (mine) {
            text.appendChild(el("div", "dp-chip-name", mine.series));
        } else {
            var open = upcoming().filter(function (r) { return r.status === "open"; }).length;
            text.appendChild(el("div", "dp-chip-sub", open + " open for registration"));
        }
        if (st.doc && !online()) { text.appendChild(el("div", "dp-chip-sub dp-warn", "Companion not running")); }
        root.appendChild(text);
        if (mine) { root.appendChild(ticking("chip", "dp-chip-time", startOf(mine), now)); }
        if (mine && mine.raceServer && mine.raceServer.join) {
            root.appendChild(button("JOIN", "join-race", mine.id, "dp-btn--primary dp-chip-join"));
        }
    };

    /** The full portal, opened from the chip or the game's DAILY RACING PORTAL tile. */
    var renderPortal = function (root, now) {
        root.style.display = st.open ? "flex" : "none";
        if (!st.open) { return; }

        var head = el("div", "dp-portal-head");
        head.appendChild(el("div", "dp-portal-title", "DAILY RACING PORTAL"));
        head.appendChild(userEl());
        if (st.doc && !auth().authenticated) { head.appendChild(button("SIGN IN WITH STEAM", "sign-in", undefined, "dp-head-btn")); }
        head.appendChild(button("CLOSE", "close", undefined, "dp-head-btn"));
        root.appendChild(head);

        if (!st.doc) {
            root.appendChild(el("div", "dp-note dp-empty", "Waiting for the companion app… Start AC EVO from Steam so it runs alongside."));
            return;
        }
        banners(root);

        var cols = el("div", "dp-portal-body");
        var left = el("div", "dp-portal-list");
        renderList(left, now);
        cols.appendChild(left);

        var right = el("div", "dp-portal-detail");
        var race = st.raceId ? findRace(st.raceId) : null;
        if (!race) { right.appendChild(el("div", "dp-note", "Pick a race on the left.")); }
        else if (st.view === "cars") { renderCars(right, race); }
        else if (st.view === "confirm-withdraw") { renderConfirmWithdraw(right, race); }
        else { renderDetail(right, race, now); }
        if (st.busy && !st.busyAction) { right.appendChild(el("div", "dp-busy", st.busy)); }
        cols.appendChild(right);
        root.appendChild(cols);
        if (st.toast && st.toast.until > now) { root.appendChild(el("div", "dp-toast dp-toast--" + st.toast.tone, st.toast.text)); }
    };

    var renderAlerts = function (root) {
        st.alerts.slice(-3).forEach(function (a) {
            var race = a.raceId ? findRace(a.raceId) : null;
            var node = el("div", "dp-alert dp-alert--" + a.kind);
            var text = el("div", "dp-alert-text");
            text.appendChild(el("div", "dp-alert-title", a.title));
            if (a.body) { text.appendChild(el("div", "dp-alert-body", a.body)); }
            node.appendChild(text);
            if (!SESSION_PAGES[page]) {
                if (a.kind === "server-open" && JOIN_PAGES[page] && race && race.raceServer && race.raceServer.join) {
                    node.appendChild(button("JOIN", "join-race", race.id, "dp-btn--primary dp-alert-btn"));
                } else if (race && page === MENU_PAGE) {
                    node.appendChild(button("VIEW", "alert-open", race.id, "dp-alert-btn"));
                }
                node.appendChild(button("DISMISS", "alert-close", a.id, "dp-alert-btn"));
            }
            root.appendChild(node);
        });
    };

    /** Your next race that has not started, unless you are already on its server. */
    var nextRace = function (now) {
        if (!online()) { return null; }
        var list = upcoming().filter(function (r) {
            return r.status === "registered" && startOf(r) > now && r.id !== joinedRace;
        });
        return list[0] || null;
    };

    /** The countdown while driving. */
    var renderNext = function (root, now) {
        var race = nextRace(now);
        root.style.display = race ? "flex" : "none";
        if (!race) { return; }
        var open = race.raceServer && race.raceServer.join;
        var text = el("div", "dp-next-text");
        text.appendChild(el("div", "dp-next-label" + (open ? " dp-warn" : ""), open ? "SERVER OPEN" : "YOUR NEXT RACE"));
        text.appendChild(el("div", "dp-next-name", race.series));
        root.appendChild(text);
        root.appendChild(ticking("next", "dp-next-time" + (startOf(race) - now <= SOON_MS ? " dp-warn" : ""), startOf(race), now));
    };

    /** Everything the chip and the portal show, apart from the running countdowns. */
    var shown = function (now) {
        var snap = snapshot();
        var race = st.raceId ? findRace(st.raceId) : null;
        return JSON.stringify([
            Boolean(st.doc), online(), st.open, st.view, st.raceId, st.form, st.carId, st.busy, st.busyAction,
            st.toast && st.toast.until > now ? st.toast : null,
            races(), Boolean(snap.races && snap.races.stale), snap.thumbs, snap.auth, snap.companion && snap.companion.update,
            upcoming().map(function (r) { return r.id; }),
            Boolean(race) && startOf(race) > now,
            new Date(now).toDateString()
        ]);
    };

    /**
     * Rebuilding replaces the element under the cursor, and a click whose press and release
     * land on different elements is lost. So rebuild only when something changed; the
     * countdowns are updated in place.
     */
    var draw = function (name, root, build, now, key) {
        if (st.drawn[name] !== key) {
            st.drawn[name] = key;
            st.ticks[name] = [];
            root.innerHTML = "";
            build(root, now);
            return;
        }
        st.ticks[name].forEach(function (t) {
            var text = countdown(t.at - now);
            if (t.node.textContent !== text) { t.node.textContent = text; }
        });
    };

    var render = function () {
        var now = Date.now();
        if (st.root) {
            var key = shown(now);
            draw("chip", st.chip, renderChip, now, key);
            draw("portal", st.root, renderPortal, now, key);
        }
        if (st.next) {
            var race = nextRace(now);
            draw("next", st.next, renderNext, now, race
                ? JSON.stringify([race.id, race.series, race.startTime, Boolean(race.raceServer), startOf(race) - now <= SOON_MS]) : "none");
        }
        if (st.alertBox) {
            st.alerts = st.alerts.filter(function (a) { return a.until > now; });
            draw("alerts", st.alertBox, renderAlerts, now, JSON.stringify([st.busy, st.alerts.map(function (a) {
                var r = a.raceId ? findRace(a.raceId) : null;
                return [a.id, Boolean(r && r.raceServer)];
            })]));
        }
    };

    // ------------------------------------------------------------------ mount

    var onClick = function (e) {
        var node = e.target;
        while (node) {
            var action = node.getAttribute && node.getAttribute("data-action");
            if (action) {
                e.stopPropagation();
                if (st.busy && action !== "close") { return; }
                st.pressed = action;
                handle(action, node.getAttribute("data-value") || undefined);
                return;
            }
            if (node === st.root || node === st.chip || node === st.alertBox) { return; }
            node = node.parentNode;
        }
    };

    /**
     * The game's main menu already has a DAILY RACING PORTAL tile under Racing, which opens
     * acevo.gg in the browser. We point it at our portal instead. The tile appears once the
     * page's template has loaded, so keep looking (and re-hook if the page rebuilds it).
     */
    var hookTile = function () {
        var tile = document.getElementById("btnPortal");
        if (!tile || tile.__dailyPortal) { return; }
        tile.onPressed = function () { openPortal(); };
        tile.__dailyPortal = true;
        log("Racing > DAILY RACING PORTAL tile now opens the portal");
    };

    var onKey = function (e) {
        if (!st.open) { return; }
        if (e.key === "Escape" || e.keyCode === 27) {
            e.stopPropagation();
            e.preventDefault();
            // One step back at a time: out of the car list or the withdraw question first.
            if (st.view !== "detail" && !st.busy) { st.view = "detail"; }
            else { st.open = false; }
            render();
        }
    };

    var mount = function () {
        var css = document.createElement("link");
        css.rel = "stylesheet";
        css.type = "text/css";
        css.href = "dailyportal/portal.css";
        document.head.appendChild(css);

        if (page === MENU_PAGE) {
            st.chip = el("div", "dp-chip");
            st.chip.addEventListener("click", onClick);
            document.body.appendChild(st.chip);

            st.root = el("div", "dp-portal");
            st.root.addEventListener("click", onClick);
            document.body.appendChild(st.root);

            document.addEventListener("keydown", onKey, true);
            hookTile();
            setInterval(hookTile, 500);
            log("chip mounted");
        }
        if (page === HUD_PAGE) {
            st.next = el("div", "dp-next");
            document.body.appendChild(st.next);
        }
        st.alertBox = el("div", "dp-alerts" + (SESSION_PAGES[page] ? " dp-alerts--session" : ""));
        st.alertBox.addEventListener("click", onClick);
        document.body.appendChild(st.alertBox);

        render();
        poll();
        setInterval(render, 1000);
    };

    if (document.body) { mount(); } else { document.addEventListener("DOMContentLoaded", mount); }
})();
