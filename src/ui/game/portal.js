/*
 * ACE Daily Portal, in game. Loaded on every UI page by our package (the boot line in
 * cohtml.js, or the tag in menu.html). On the main menu: a small chip that tells you your next
 * race, and the full portal, opened from a DAILY RACES button between RACING and FREE ROAM or from
 * the game's own Racing > DAILY RACING PORTAL tile.
 * In a session: the portal again, from a DAILY RACES button in the pause menu and the pitlane.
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
    var INGAME_PAGE = "ingame.html";    // the pause menu, the pitlane and the other screens of a session
    var DIALOG_CLASS = "ks-modaldialog-active";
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
    var CARS_KEY = "dailyportal.cars";
    var CARS_DELAY_MS = 300;    // how long a race stays selected before its cars are loaded
    var SOON_MS = 600000;
    var SILENT_MS = 12000;
    var REQUEST_TIMEOUT_MS = 25000;
    // The portal cannot scroll, so the race list stops where its column does. In rem, as in portal.css.
    var LIST_ROOM = 49;
    var ROW_ROOM = 3.4;
    var HEADING_ROOM = 2.2;
    var BANNER_ROOM = 3.4;
    var CARS_ROOMY = 16;    // with more cars than this, the picker goes to three tighter columns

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
        view: "detail",     // detail, or a pop-up over it: cars | confirm-withdraw | confirm-sign-out
        raceId: null,
        forms: {},          // race id -> its cars, see ensureCars()
        cars: { picked: {}, booked: {} },   // class -> car picked last, race id -> car registered with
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
    var savedCars = recall(CARS_KEY, null);
    if (savedCars && savedCars.picked && savedCars.booked) { st.cars = savedCars; }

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
            schedulePoll(Object.keys(st.pending).length ? POLL_BUSY_MS : SESSION_PAGES[page] && !st.open ? POLL_SESSION_MS : POLL_MS);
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

    /** The cars of the race on screen: { state: "loading" | "ready" | "failed", cars, carId, error }. */
    var formOf = function (race) { return (race && st.forms[race.id]) || null; };

    var carOf = function (form) {
        return (form && form.cars || []).filter(function (c) { return c.id === form.carId; })[0] || null;
    };

    /** acevo.gg names cars "Ferrari 296 GT3 - GT3"; the class is on the page already. */
    var carName = function (fullName, race) {
        var tail = " - " + race.carClass;
        var name = String(fullName);
        return name.length > tail.length && name.slice(-tail.length) === tail ? name.slice(0, -tail.length) : name;
    };

    /** The game's own picture of a car, by its full name on acevo.gg: "<car> - <setup>". */
    var carPicture = function (fullName) {
        var all = window.__dailyPortalCars || {};
        var cut = fullName.lastIndexOf(" - ");
        var list = all[fullName] || (cut > 0 && all[fullName.slice(0, cut)]);
        if (!list || !list.length) { return null; }
        var setup = fullName.slice(cut + 3);
        var match = list.filter(function (p) { return p[0] === setup; })[0] || list[0];
        return "/thumbnail_bypreset/" + match[1];
    };

    /** Cars are loaded when their race comes on screen, so that registering takes one press. */
    var ensureCars = function () {
        var race = st.open && st.raceId ? findRace(st.raceId) : null;
        if (!race || race.status !== "open" || !auth().authenticated || !online() || st.busy || formOf(race)) { return; }
        var form = { state: "loading", cars: [], carId: null, error: "" };
        st.forms[race.id] = form;
        setTimeout(function () {
            // Only passing by: don't ask acevo.gg for every race on the way.
            if (st.raceId !== race.id || !st.open) {
                if (st.forms[race.id] === form) { delete st.forms[race.id]; }
                return;
            }
            api("GET", "/api/daily-races/" + encodeURIComponent(race.id) + "/register-form").then(function (data) {
                form.state = "ready";
                form.cars = data.cars || [];
                form.carId = data.selectedCarId || (form.cars[0] && form.cars[0].id) || null;
                // The car picked last time for this class, when this race has it.
                var last = st.cars.picked[race.carClass];
                form.cars.forEach(function (c) { if (c.name === last) { form.carId = c.id; } });
                render();
            }, function (err) {
                form.state = "failed";
                form.error = err.message || String(err);
                render();
            });
        }, CARS_DELAY_MS);
    };

    var pickCar = function (race, carId) {
        var form = formOf(race);
        if (!form) { return; }
        form.carId = carId;
        st.view = "detail";
        var car = carOf(form);
        if (car) { st.cars.picked[race.carClass] = car.name; }
        remember(CARS_KEY, st.cars);
    };

    var register = function (race) {
        var form = formOf(race);
        var car = carOf(form);
        if (!car) { return; }
        run("REGISTERING…", api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/register", { carId: car.id }), function () {
            delete st.forms[race.id];
            // acevo.gg doesn't say which car you're in. Forget the races that are gone.
            Object.keys(st.cars.booked).forEach(function (id) { if (!findRace(id)) { delete st.cars.booked[id]; } });
            st.cars.booked[race.id] = car.name;
            remember(CARS_KEY, st.cars);
            toast("You're registered. See you on the grid.", "success");
        });
    };

    var withdraw = function (race) {
        run("WITHDRAWING…", api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/withdraw"), function () {
            st.view = "detail";
            delete st.cars.booked[race.id];
            remember(CARS_KEY, st.cars);
            toast("You've withdrawn from this race.", "info");
        });
    };

    var signIn = function () {
        run("OPENING STEAM…", api("POST", "/auth/steam-login"), function () {
            toast("Finish signing in in the window that opened on your desktop.", "info");
        });
    };

    var signOut = function () {
        run("SIGNING OUT…", api("POST", "/auth/logout"), function () {
            st.view = "detail";
            st.forms = {};
            toast("You're signed out of acevo.gg.", "info");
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
        st.forms = {};
        holdGameMenu();
        if (page === INGAME_PAGE) { schedulePoll(0); }      // polled slowly until now
        render();
    };

    var closePortal = function () {
        st.open = false;
        // Not before every listener has seen the key press that closed us, see onAction.
        setTimeout(releaseGameMenu, 0);
    };

    /** One step back at a time: out of the pop-up first. */
    var stepBack = function () {
        if (st.view !== "detail" && !st.busy) { st.view = "detail"; }
        else { closePortal(); }
        render();
    };

    var handle = function (action, value) {
        var race = findRace(st.raceId);
        if (action === "step-back") { stepBack(); return; }
        else if (action === "alert-close") { dropAlert(value); }
        else if (action === "alert-open") {
            openPortal();
            if (findRace(value)) { st.raceId = value; }
            st.alerts = st.alerts.filter(function (a) { return a.raceId !== value; });
        }
        else if (action === "select") { st.raceId = value; st.view = "detail"; }
        else if (action === "back") { st.view = "detail"; }
        else if (action === "book" && race) { register(race); }
        else if (action === "change-car") { st.view = "cars"; }
        else if (action === "car" && race) { pickCar(race, value); }
        else if (action === "reload-cars" && race) { delete st.forms[race.id]; }
        else if (action === "withdraw") { st.view = "confirm-withdraw"; }
        else if (action === "confirm-withdraw" && race) { withdraw(race); }
        else if (action === "sign-in") { signIn(); }
        else if (action === "sign-out") { st.view = "confirm-sign-out"; }
        else if (action === "confirm-sign-out") { signOut(); }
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
    /** A label and its value side by side, as in the game's track and car tiles. */
    var fact = function (parent, label, value) {
        if (!value && value !== 0) { return; }
        var f = el("div", "dp-fact");
        f.appendChild(el("div", "dp-label", label));
        f.appendChild(el("div", "dp-value", value));
        parent.appendChild(f);
    };
    /** A label above its value, as in the game's mode tile. */
    var stat = function (parent, label, value, unit) {
        var node = el("div", "dp-stat");
        node.appendChild(el("div", "dp-label", label));
        var line = el("div", "dp-stat-line");
        line.appendChild(value.nodeType ? value : el("div", "dp-value", value));
        if (unit) { line.appendChild(el("div", "dp-unit", unit)); }
        node.appendChild(line);
        parent.appendChild(node);
    };

    var rating = function (label, value, rank) {
        var node = el("div", "dp-rating");
        node.appendChild(el("div", "dp-label", label));
        node.appendChild(el("div", "dp-value", value));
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

    /** Returns how many it added: each takes room from the race list. */
    var banners = function (root) {
        var before = root.childNodes.length;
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
        return root.childNodes.length - before;
    };

    var renderList = function (root, now, room) {
        var all = upcoming();
        var day = new Date(now).toDateString();
        var next = new Date(now);
        next.setDate(next.getDate() + 1);
        var left = room - HEADING_ROOM;
        var count = 0;
        root.appendChild(el("div", "dp-heading", "UP NEXT"));
        while (count < all.length) {
            var r = all[count];
            // Races on a later day get a heading; one already running stays under UP NEXT.
            var d = new Date(r.startTime);
            var newDay = d.getTime() > now && d.toDateString() !== day;
            var needed = ROW_ROOM + (newDay ? HEADING_ROOM : 0);
            // Room for "+ 12 later" too, unless this is the last one.
            if (left < needed + (count < all.length - 1 ? HEADING_ROOM : 0)) { break; }
            left -= needed;
            count += 1;
            if (newDay) {
                day = d.toDateString();
                root.appendChild(el("div", "dp-heading",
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
            root.appendChild(row);
        }
        if (!all.length) { root.appendChild(el("div", "dp-note", "No upcoming races.")); }
        if (all.length > count) { root.appendChild(el("div", "dp-heading", "+ " + (all.length - count) + " LATER")); }
    };

    /** The event, laid out like the game's mode tile: what it is on the left, its numbers on the right. */
    var renderEvent = function (root, race, now) {
        var tile = el("div", "dp-tile dp-event");
        tile.appendChild(el("div", "dp-event-pic"));
        tile.appendChild(el("div", "dp-event-shade"));
        var name = el("div", "dp-event-name");
        name.appendChild(tag(race.status));
        name.appendChild(el("div", "dp-title", String(race.series).toUpperCase()));
        tile.appendChild(name);

        var stats = el("div", "dp-stats");
        var s = race.sessions || {};
        if (startOf(race) > now) { stat(stats, "STARTS IN", ticking("portal", "dp-value dp-value--big", startOf(race), now)); }
        else { stat(stats, "STARTED AT", el("div", "dp-value dp-value--big", clock(race.startTime))); }
        [["PRACTICE", s.practice], ["QUALIFYING", s.qualifying], ["RACE", s.race]].forEach(function (x) {
            if (x[1]) { stat(stats, x[0], x[1].value, String(x[1].unit).toUpperCase()); }
        });
        tile.appendChild(stats);
        root.appendChild(tile);
    };

    /** The track, laid out like the game's own track tile: the facts on a dark panel, the picture beside it. */
    var renderTrack = function (root, race) {
        var tile = el("div", "dp-tile dp-track");
        // The race's picture, when the companion has saved one for the game.
        var pic = (snapshot().thumbs || {})[race.id];
        var panel = el("div", "dp-track-panel" + (pic ? "" : " dp-track-panel--full"));
        var name = el("div", "dp-track-name");
        name.appendChild(el("div", "", race.track));
        if (race.trackLayout) { name.appendChild(el("div", "dp-track-layout", race.trackLayout)); }
        panel.appendChild(name);
        fact(panel, "START", clock(race.startTime));
        fact(panel, "CLASS", race.carClass);
        fact(panel, "DRIVERS", race.registeredCount + (race.maxEntries ? " / " + race.maxEntries : ""));
        fact(panel, "CONDITIONS", race.conditions);
        tile.appendChild(panel);
        if (pic) {
            var img = el("div", "dp-track-pic");
            img.style.backgroundImage = "url('" + pic + "')";
            tile.appendChild(img);
        }
        root.appendChild(tile);
    };

    /** The car you'd race, or are registered with. Pressing it changes it, as on the Single Player page. */
    var renderCar = function (root, race) {
        var form = formOf(race);
        var booked = race.status === "registered" ? st.cars.booked[race.id] : null;
        if (!booked && (race.status !== "open" || !auth().authenticated)) { return; }
        var car = carOf(form);
        var name = booked || (car && car.name);
        var pic = name ? carPicture(name) : null;
        var choice = !booked && form && form.cars.length > 1;
        var tile = el("div", "dp-tile dp-mycar" + (choice ? " dp-mycar--choice" : "") + (pic ? " dp-mycar--pic" : ""));
        if (pic) { tile.style.backgroundImage = "url('" + pic + "')"; }
        if (choice) { tile.setAttribute("data-action", "change-car"); }
        tile.appendChild(el("div", "dp-label", "YOUR CAR"));
        if (name) { tile.appendChild(el("div", "dp-title", carName(name, race))); }
        else { tile.appendChild(el("div", "dp-note dp-mycar-note", form && form.state === "failed" ? form.error : form && form.state === "ready" ? "None" : "Loading…")); }
        if (choice) { tile.appendChild(el("div", "dp-mycar-change", "CHANGE CAR")); }
        root.appendChild(tile);
    };

    var renderPractice = function (root, race) {
        var servers = race.practiceServers || [];
        if (!servers.length) { return; }
        var head = el("div", "dp-servers-head");
        head.appendChild(el("div", "dp-heading", "PRACTICE SERVERS"));
        head.appendChild(el("div", "dp-note", JOIN_PAGES[page] ? "Open to everyone, no registration needed" : "Join them from the main menu"));
        root.appendChild(head);
        var box = el("div", "dp-pairs");
        servers.forEach(function (p, i) {
            var line = el("div", "dp-server");
            line.appendChild(el("div", "dp-server-name", p.name || "Practice server " + (i + 1)));
            if (JOIN_PAGES[page]) { line.appendChild(button("JOIN", "join-practice", String(i))); }
            box.appendChild(line);
        });
        root.appendChild(box);
    };

    var renderDetail = function (root, race) {
        var tiles = el("div", "dp-tiles");
        renderTrack(tiles, race);
        renderCar(tiles, race);
        root.appendChild(tiles);
        if (race.description) { root.appendChild(el("div", "dp-tile dp-desc", race.description)); }
        renderPractice(root, race);
    };

    /** A pop-up over the page, like the game's own prompts. */
    var popup = function (root, title, cls) {
        var shade = el("div", "dp-popup-shade");
        var box = el("div", "dp-popup" + (cls || ""));
        box.appendChild(el("div", "dp-popup-title", title));
        shade.appendChild(box);
        root.appendChild(shade);
        return box;
    };

    var renderCars = function (root, race) {
        var form = formOf(race);
        var cars = form.cars;
        var dense = cars.length > CARS_ROOMY;
        var box = popup(root, "CHOOSE YOUR CAR", dense ? " dp-popup--wide" : "");
        var list = el("div", "dp-pairs" + (dense ? " dp-pairs--dense" : ""));
        cars.forEach(function (c) {
            var row = el("div", "dp-car" + (c.id === form.carId ? " is-selected" : ""), carName(c.name, race));
            row.setAttribute("data-action", "car");
            row.setAttribute("data-value", c.id);
            list.appendChild(row);
        });
        // Two cars on the last line of three would otherwise sit at its two ends.
        if (dense && cars.length % 3 === 2) { list.appendChild(el("div", "dp-car dp-car--none")); }
        box.appendChild(list);
        var foot = el("div", "dp-popup-foot");
        foot.appendChild(button("CANCEL", "back", undefined, "dp-popup-btn"));
        box.appendChild(foot);
    };

    var renderConfirmWithdraw = function (root, race) {
        var box = popup(root, "WITHDRAW FROM THIS RACE?");
        box.appendChild(el("div", "dp-popup-text", race.series + ", " + trackOf(race) + ", " + clock(race.startTime)));
        box.appendChild(el("div", "dp-popup-text dp-note", "You'll give up your spot on the grid. You can register again while registration is still open."));
        var foot = el("div", "dp-popup-foot");
        foot.appendChild(button("CANCEL", "back", undefined, "dp-popup-btn"));
        foot.appendChild(button("WITHDRAW", "confirm-withdraw", undefined, "dp-popup-btn"));
        box.appendChild(foot);
    };

    var renderConfirmSignOut = function (root) {
        var box = popup(root, "SIGN OUT OF ACEVO.GG?");
        box.appendChild(el("div", "dp-popup-text dp-note", "Races you've registered for stay registered. Sign in again to see them here."));
        var foot = el("div", "dp-popup-foot");
        foot.appendChild(button("CANCEL", "back", undefined, "dp-popup-btn"));
        foot.appendChild(button("SIGN OUT", "confirm-sign-out", undefined, "dp-popup-btn"));
        box.appendChild(foot);
    };

    /** The bar along the bottom, where the game has START SESSION: the next step, or why there is none. */
    var renderBar = function (root, race) {
        var bar = el("div", "dp-bar");
        var note = function (text) { bar.appendChild(el("div", "dp-bar-note", text)); };
        var go = function (label, action, value) { bar.appendChild(button(label, action, value, "dp-bar-btn dp-bar-btn--go")); };
        if (!race) {
            note("Pick a race");
        } else if (race.status === "registered") {
            if (race.raceServer && race.raceServer.join) {
                if (JOIN_PAGES[page]) { go("JOIN RACE SERVER", "join-race", race.id); }
                else { note("The race server is open. Return to the main menu to join it"); }
            } else {
                note(race.raceServerOpensAt ? "You're registered. The race server opens at " + clock(race.raceServerOpensAt)
                    : "You're registered. The race server appears here shortly before the start");
            }
        } else if (race.status === "open") {
            var form = formOf(race);
            if (!auth().authenticated) { go("SIGN IN WITH STEAM TO REGISTER", "sign-in"); }
            else if (form && form.state === "failed") { go("TRY AGAIN", "reload-cars"); }
            else if (form && form.state === "ready" && !carOf(form)) { note("acevo.gg offered no cars for this race"); }
            else if (form && form.state === "ready") { go("REGISTER", "book"); }
            else { note("Loading the cars for this race…"); }
        } else if (race.status === "scheduled") {
            note("Registration opens at " + clock(race.registrationOpens));
        } else if (race.status === "closed") {
            note("Registration is closed");
        } else if (race.status === "in_progress") {
            note("This race is under way");
        }
        root.appendChild(bar);
    };

    /** The small chip on the main menu, only to read: your next race, or how many are open. */
    var renderChip = function (root, now) {
        root.style.display = st.open ? "none" : "flex";
        var text = el("div", "dp-chip-text");
        var mine = st.doc ? booked() : null;
        var open = Boolean(mine && mine.raceServer && mine.raceServer.join);
        text.appendChild(el("div", "dp-chip-label" + (open ? " dp-warn" : ""),
            open ? "SERVER OPEN" : mine ? "YOUR NEXT RACE" : "DAILY RACES"));
        if (!st.doc) {
            text.appendChild(el("div", "dp-chip-sub", "Waiting for the companion…"));
        } else if (mine) {
            text.appendChild(el("div", "dp-chip-name", mine.series));
        } else {
            var count = upcoming().filter(function (r) { return r.status === "open"; }).length;
            text.appendChild(el("div", "dp-chip-sub", count + " open for registration"));
        }
        if (st.doc && !online()) { text.appendChild(el("div", "dp-chip-sub dp-warn", "Companion not running")); }
        root.appendChild(text);
        if (mine) { root.appendChild(ticking("chip", "dp-chip-time", startOf(mine), now)); }
    };

    /** The full portal, opened from our button in the game's menus or its DAILY RACING PORTAL tile. */
    var renderPortal = function (root, now) {
        root.style.display = st.open ? "flex" : "none";
        // The game's own page steps aside, so only the scene shows through, as behind its pages.
        document.body.classList[st.open ? "add" : "remove"]("dp-open");
        if (!st.open) { return; }

        var race = st.doc && st.raceId ? findRace(st.raceId) : null;
        var frame = el("div", "dp-frame");
        root.appendChild(frame);

        // Like the game's page header: its logo, and where you are.
        var head = el("div", "dp-head");
        head.appendChild(el("div", "dp-logo"));
        head.appendChild(el("div", "dp-path", "/Daily Races"));
        head.appendChild(userEl());
        if (st.doc) {
            var signedIn = auth().authenticated;
            head.appendChild(button(signedIn ? "SIGN OUT" : "SIGN IN WITH STEAM", signedIn ? "sign-out" : "sign-in", undefined, "dp-head-btn"));
        }
        frame.appendChild(head);

        if (st.doc) {
            var room = LIST_ROOM - BANNER_ROOM * banners(frame);
            var cols = el("div", "dp-cols");
            var left = el("div", "dp-list");
            renderList(left, now, room);
            cols.appendChild(left);
            var right = el("div", "dp-detail");
            if (race) {
                renderEvent(right, race, now);
                renderDetail(right, race);
            }
            cols.appendChild(right);
            frame.appendChild(cols);
            renderBar(frame, race);
        } else {
            var wait = el("div", "dp-cols");
            wait.appendChild(el("div", "dp-note", "Waiting for the companion app… Start AC EVO from Steam so it runs alongside."));
            frame.appendChild(wait);
        }

        // Like the game's bottom bar. Withdrawing sits here, away from the main action.
        var foot = el("div", "dp-foot");
        foot.appendChild(button("BACK", "step-back", undefined, "dp-foot-btn"));
        if (race && race.status === "registered") {
            foot.appendChild(button("WITHDRAW FROM THIS RACE", "withdraw", undefined, "dp-foot-btn"));
        }
        frame.appendChild(foot);
        if (race && st.view === "cars") { renderCars(root, race); }
        else if (race && st.view === "confirm-withdraw") { renderConfirmWithdraw(root, race); }
        else if (st.view === "confirm-sign-out") { renderConfirmSignOut(root); }
        if (st.toast && st.toast.until > now) { frame.appendChild(el("div", "dp-toast dp-toast--" + st.toast.tone, st.toast.text)); }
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

    /** A pop-up closes by itself when its race or the sign-in moved on, or it would swallow the next Esc. */
    var settleView = function () {
        var race = st.raceId ? findRace(st.raceId) : null;
        var form = formOf(race);
        if (st.view === "cars" && !(race && race.status === "open" && form && form.cars.length)) { st.view = "detail"; }
        if (st.view === "confirm-withdraw" && !(race && race.status === "registered")) { st.view = "detail"; }
        if (st.view === "confirm-sign-out" && !auth().authenticated) { st.view = "detail"; }
    };

    /** Everything the chip and the portal show, apart from the running countdowns. */
    var shown = function (now) {
        var snap = snapshot();
        var race = st.raceId ? findRace(st.raceId) : null;
        return JSON.stringify([
            Boolean(st.doc), online(), st.open, st.view, st.raceId, formOf(race), st.cars.booked, st.busy, st.busyAction,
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
            ensureCars();
            settleView();
            var key = shown(now);
            if (st.chip) { draw("chip", st.chip, renderChip, now, key); }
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
                if (st.busy && action !== "step-back") { return; }
                st.pressed = action;
                handle(action, node.getAttribute("data-value") || undefined);
                return;
            }
            if (node === st.root || node === st.alertBox) { return; }
            node = node.parentNode;
        }
    };

    /**
     * The game's main menu already has a DAILY RACING PORTAL tile under Racing, which opens
     * acevo.gg in the browser. We point it at our portal instead. The tile appears once the
     * page's template has loaded, so keep looking (and re-hook if the page rebuilds it, or sets
     * its own handler after ours).
     */
    var onTile = function () { openPortal(); };
    var hookTile = function () {
        var tile = document.getElementById("btnPortal");
        if (!tile || tile.onPressed === onTile) { return; }
        tile.onPressed = onTile;
        log("Racing > DAILY RACING PORTAL tile now opens the portal");
    };

    /** Escape in the browser preview; in the game it comes as an action, see onAction. */
    var onKey = function (e) {
        if (!st.open || window.engine) { return; }
        if (e.key === "Escape" || e.keyCode === 27) {
            e.stopPropagation();
            e.preventDefault();
            stepBack();
        }
    };

    // ------------------------------------------------------------------ the game's menus
    //
    // Our button goes in the main menu (<ks-page-main>, menu.html), the pause menu (<ks-pausemenu>)
    // and the pitlane (<ks-page-pitlane>, both ingame.html). On the game's "cancel" action (Escape,
    // or B on a controller) the pause menu resumes driving, and the other two ask whether to quit.
    // While the portal is open none of that should happen:
    //   - a class on <body>, which the game sets while a dialog is open, stops the pause menu, and
    //     keeps the buttons of all three out of keyboard and controller navigation;
    //   - the other two do not look at that class, so we stand in front of their handleQuit.

    // They ask three frames after the action. Counted in frames too, so a stutter changes nothing.
    var CANCEL_FRAMES = 10;
    var cancelFrames = 0;
    var countCancel = function () {
        cancelFrames -= 1;
        if (cancelFrames > 0) { requestAnimationFrame(countCancel); }
    };

    var gameDialogShown = function () {
        var dialog = document.querySelector("ks-modaldialog");
        return Boolean(dialog) && dialog.classList.contains("visible");
    };

    /**
     * The shoulder buttons step along the main menu's row by selecting the next button, which opens
     * its submenu. Ours has none and would hold them up, so it passes them on to the far side.
     */
    var passOver = function (ours) {
        ours.toggle = function (on) {
            var selected = ours.parentNode.querySelector(".selected");
            var next = document.getElementById(selected && selected.id === "btnFreeroam" ? "btnDrive" : "btnFreeroam");
            if (!on || !next) { return; }
            next.focus();
            next.toggle(true, true);
        };
    };

    var MENUS = [
        {
            name: "main menu",
            button: "btnDailyPortalMain",
            look: "",
            shown: function () { return Boolean(document.querySelector("ks-page-main")); },
            before: "ks-page-main #panelMenu #btnFreeroam",
            added: function (ours) {
                passOver(ours);
                // The row and the tiles under it are as wide as the game's own buttons need.
                document.querySelector("ks-page-main #wrapperMenu").classList.add("dp-has-button");
            }
        },
        {
            name: "pause menu",
            button: "btnDailyPortal",
            look: " rounded-half",
            shown: function () {
                var menu = document.querySelector("ks-pausemenu");
                return Boolean(menu) && menu.classList.contains("visible");
            },
            before: "ks-pausemenu #btnReplay"
        },
        {
            name: "pitlane",
            button: "btnDailyPortalPitlane",
            look: "",
            shown: function () { return Boolean(document.querySelector("ks-page-pitlane")); },
            before: "ks-page-pitlane .menu #btnReplay"
        }
    ];
    /** The menu in front, if any: the pause menu covers the pitlane. */
    var shownMenu = function () {
        return MENUS.filter(function (m) { return m.shown(); })[0] || null;
    };

    var holdGameMenu = function () {
        document.body.classList.add(DIALOG_CLASS);
        // Enter presses whatever has the focus, even behind the portal.
        if (document.activeElement && document.activeElement.blur) { document.activeElement.blur(); }
    };

    var releaseGameMenu = function () {
        // Opened again meanwhile, or the class now belongs to a dialog of the game's.
        if (st.open || gameDialogShown()) { return; }
        document.body.classList.remove(DIALOG_CLASS);
        var menu = shownMenu();
        var ours = menu && document.getElementById(menu.button);
        if (ours) { ours.focus(); }
    };

    /** The game's own input actions; the only way we hear of Escape here, so that one press is one step. */
    var onAction = function (e) {
        if (!st.open || e.detail !== "cancel") { return; }
        if (cancelFrames <= 0) { requestAnimationFrame(countCancel); }
        cancelFrames = CANCEL_FRAMES;
        stepBack();
    };

    var guardQuit = function () {
        var menu = document.querySelector("ks-page-main, ks-page-pitlane");
        if (!menu || menu.__dailyPortal || typeof menu.handleQuit !== "function") { return; }
        var ask = menu.handleQuit;
        menu.handleQuit = function () {
            // The press that closed the portal, or took it one step back.
            if (cancelFrames > 0) { return; }
            // One of the game's listeners can keep the action from reaching ours: it ends up here.
            if (st.open) { onAction({ detail: "cancel" }); return; }
            ask.apply(menu, arguments);
        };
        menu.__dailyPortal = true;
    };

    /** Adds our button to each menu once its template has loaded, and again if it is rebuilt. */
    var hookGameMenus = function () {
        guardQuit();
        MENUS.forEach(function (menu) {
            // Next to a button that is there in every kind of session.
            var next = document.querySelector(menu.before);
            if (!next || document.getElementById(menu.button)) { return; }
            // The game's own button element: it brings the look, the sounds and controller support.
            var box = document.createElement("div");
            box.innerHTML = "<ks-btnbasic id='" + menu.button + "' class='focusable" + menu.look + "'>" +
                "<div slot='name'>DAILY RACES</div></ks-btnbasic>";
            var ours = box.firstChild;
            ours.onPressed = function () { openPortal(); };
            next.parentNode.insertBefore(ours, next);
            if (menu.added) { menu.added(ours); }
            log("button added to the " + menu.name);
        });
        if (!st.open || !window.engine) { return; }     // the preview has none of these menus
        // The session moved on, or the game has something to say: get out of the way.
        if (!shownMenu() || gameDialogShown()) {
            closePortal();
            render();
        } else {
            document.body.classList.add(DIALOG_CLASS);
        }
    };

    var mount = function () {
        var css = document.createElement("link");
        css.rel = "stylesheet";
        css.type = "text/css";
        css.href = "dailyportal/portal.css";
        document.head.appendChild(css);
        if (page === MENU_PAGE || page === INGAME_PAGE) {
            // The game's car pictures by name, see src/game/cars.ts. Without it, tiles have no picture.
            var cars = document.createElement("script");
            cars.src = "dailyportal/cars.js";
            document.head.appendChild(cars);
        }

        if (page === MENU_PAGE) {
            st.chip = el("div", "dp-chip");
            document.body.appendChild(st.chip);

            st.root = el("div", "dp-portal");
            st.root.addEventListener("click", onClick);
            document.body.appendChild(st.root);

            document.addEventListener("keydown", onKey, true);
            hookTile();
            setInterval(hookTile, 500);
            log("chip mounted");
        }
        if (page === INGAME_PAGE) {
            st.root = el("div", "dp-portal");
            st.root.addEventListener("click", onClick);
            document.body.appendChild(st.root);

        }
        if (st.root) {
            window.addEventListener("ui.action", onAction, true);
            hookGameMenus();
            setInterval(hookGameMenus, 500);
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
