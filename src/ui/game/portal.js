/*
 * ACE Daily Portal, in game. Loaded on every UI page by our package (the boot line in
 * cohtml.js, or the tag in menu.html). On the main menu: a small chip with your next race,
 * and the full portal, opened from the chip or the game's own Racing > DAILY RACING PORTAL tile.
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
    var PAGES = { "menu.html": true };
    var JOIN_PAGES = { "menu.html": true, "multiplayer.html": true };
    var POLL_MS = 1000;
    var POLL_BUSY_MS = 250;
    var SILENT_MS = 12000;
    var REQUEST_TIMEOUT_MS = 25000;
    var LIST_MAX = 14;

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
        counter: 0
    };
    window.DailyPortal = st;

    log("loaded on " + page + " through " + via);
    if (!PAGES[page]) { return; }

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
            }
            render();
            schedulePoll(Object.keys(st.pending).length ? POLL_BUSY_MS : POLL_MS);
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

    var joinServer = function (server) {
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
    var len = function (x) { return x ? x.value + " " + x.unit : null; };
    var formatOf = function (r) {
        var s = r.sessions || {};
        var parts = [];
        if (s.practice) { parts.push("P " + len(s.practice)); }
        if (s.qualifying) { parts.push("Q " + len(s.qualifying)); }
        if (s.race) { parts.push("R " + len(s.race)); }
        return parts.join(" · ");
    };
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
            if (target) { joinServer(target.raceServer); }
        }
        else if (action === "join-practice" && race) { joinServer((race.practiceServers || [])[Number(value)]); }
        render();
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
    var fact = function (parent, label, value) {
        if (!value && value !== 0) { return; }
        var f = el("div", "dp-fact");
        f.appendChild(el("div", "dp-fact-label", label));
        f.appendChild(el("div", "dp-fact-value", value));
        parent.appendChild(f);
    };

    var ratingsEl = function () {
        var a = auth();
        var user = el("div", "dp-user");
        var r = a.authenticated ? a.ratings : null;
        if (r && (r.grid !== null || r.safety !== null)) {
            if (r.grid !== null && r.grid !== undefined) {
                user.appendChild(el("span", "dp-rating", "GR " + r.grid));
                if (r.gridRank) { user.appendChild(el("span", "dp-rank dp-rank--" + String(r.gridRank).toLowerCase(), r.gridRank)); }
            }
            if (r.safety !== null && r.safety !== undefined) {
                user.appendChild(el("span", "dp-rating", "SR " + Number(r.safety).toFixed(1)));
            }
        } else if (a.authenticated) {
            user.textContent = a.username || "SIGNED IN";
        }
        return user;
    };

    var banners = function (root) {
        if (!online()) {
            root.appendChild(el("div", "dp-note dp-warn", "The companion app is not running (last seen " + clock(new Date(st.written).toISOString()) + ")."));
        }
        var snap = snapshot();
        if (snap.races && snap.races.stale) {
            root.appendChild(el("div", "dp-note dp-warn", "ACEVO.GG CHANGED: the race list can't be read right now."));
        }
        var companion = snap.companion || {};
        if (companion.update && companion.update.latest) {
            root.appendChild(el("div", "dp-note dp-update",
                "UPDATE AVAILABLE: version " + companion.update.latest +
                ". Download it from github.com/Salgueirinho/ace-daily-portal/releases"));
        }
    };

    var renderList = function (root) {
        var list = el("div", "dp-list");
        var items = upcoming().slice(0, LIST_MAX);
        items.forEach(function (r) {
            var row = el("div", "dp-row dp-" + r.status + (r.id === st.raceId ? " is-selected" : ""));
            row.setAttribute("data-action", "select");
            row.setAttribute("data-value", r.id);
            row.appendChild(el("div", "dp-time", clock(r.startTime)));
            var info = el("div", "dp-info");
            info.appendChild(el("div", "dp-series", r.series));
            info.appendChild(el("div", "dp-sub", trackOf(r) + (formatOf(r) ? " · " + formatOf(r) : "")));
            row.appendChild(info);
            var side = el("div", "dp-side");
            side.appendChild(el("div", "dp-status", STATUS[r.status] || r.status));
            side.appendChild(el("div", "dp-count", r.registeredCount + (r.maxEntries ? "/" + r.maxEntries : "")));
            row.appendChild(side);
            list.appendChild(row);
        });
        if (!items.length) { list.appendChild(el("div", "dp-note", "No upcoming races.")); }
        root.appendChild(list);
    };

    var tile = function (parent, label, value, cls) {
        if (!value && value !== 0) { return; }
        var t = el("div", "dp-tile " + (cls || ""));
        t.appendChild(el("div", "dp-tile-label", label));
        t.appendChild(el("div", "dp-tile-value", value));
        parent.appendChild(t);
    };

    var renderDetail = function (root, race, now) {
        var hero = el("div", "dp-dhero");
        var heroText = el("div", "dp-dhero-text");
        heroText.appendChild(el("div", "dp-pill dp-" + race.status, STATUS[race.status] || race.status));
        heroText.appendChild(el("div", "dp-detail-series", race.series));
        heroText.appendChild(el("div", "dp-detail-track", trackOf(race)));
        hero.appendChild(heroText);
        var when = el("div", "dp-dhero-when");
        when.appendChild(el("div", "dp-tile-label", "STARTS IN"));
        when.appendChild(el("div", "dp-dhero-count", countdown(Date.parse(race.startTime) - now)));
        when.appendChild(el("div", "dp-dhero-clock", clock(race.startTime)));
        hero.appendChild(when);
        root.appendChild(hero);

        var tiles = el("div", "dp-tiles");
        tile(tiles, "FORMAT", formatOf(race));
        tile(tiles, "CLASS", race.carClass);
        tile(tiles, "CONDITIONS", race.conditions);
        tile(tiles, "DRIVERS", race.registeredCount + (race.maxEntries ? " / " + race.maxEntries : ""));
        if (race.status === "scheduled") { tile(tiles, "REGISTRATION OPENS", clock(race.registrationOpens)); }
        root.appendChild(tiles);
        if (race.description) { root.appendChild(el("div", "dp-desc", race.description)); }

        var actions = el("div", "dp-actions");
        var signedIn = auth().authenticated;
        if (race.status === "registered") {
            if (race.raceServer && race.raceServer.join) {
                actions.appendChild(button("JOIN RACE SERVER", "join-race", race.id, "dp-btn--join dp-btn--lg"));
            } else if (race.raceServerOpensAt) {
                actions.appendChild(el("div", "dp-note", "You're registered. The race server opens at " + clock(race.raceServerOpensAt) + "."));
            } else {
                actions.appendChild(el("div", "dp-note", "You're registered. The race server appears here shortly before the start."));
            }
            actions.appendChild(button("WITHDRAW", "withdraw", undefined, "dp-btn--ghost"));
        } else if (race.status === "open") {
            actions.appendChild(signedIn ? button("REGISTER FOR THIS RACE", "book", undefined, "dp-btn--primary dp-btn--lg")
                : button("SIGN IN WITH STEAM TO REGISTER", "sign-in", undefined, "dp-btn--primary dp-btn--lg"));
        }
        root.appendChild(actions);

        var practice = race.practiceServers || [];
        if (practice.length) {
            var box = el("div", "dp-servers");
            box.appendChild(el("div", "dp-servers-title", "PRACTICE SERVERS · OPEN TO ALL"));
            practice.forEach(function (p, i) {
                var line = el("div", "dp-server");
                line.appendChild(el("div", "dp-server-name", p.name || "Practice server " + (i + 1)));
                line.appendChild(button("JOIN", "join-practice", String(i), "dp-btn--ghost dp-btn--md"));
                box.appendChild(line);
            });
            root.appendChild(box);
        }
    };

    var renderCars = function (root, race) {
        var hero = el("div", "dp-dhero");
        var heroText = el("div", "dp-dhero-text");
        heroText.appendChild(el("div", "dp-pill", "CHOOSE YOUR CAR"));
        heroText.appendChild(el("div", "dp-detail-series", race.series));
        heroText.appendChild(el("div", "dp-detail-track", trackOf(race) + " · " + clock(race.startTime)));
        hero.appendChild(heroText);
        var top = el("div", "dp-backrow");
        top.appendChild(button("‹ BACK TO RACE", "back", undefined, "dp-btn--ghost dp-btn--md"));
        root.appendChild(top);
        root.appendChild(hero);

        var list = el("div", "dp-cars");
        var cars = (st.form && st.form.cars) || [];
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
        var actions = el("div", "dp-actions");
        if (cars.length) { actions.appendChild(button("CONFIRM REGISTRATION", "confirm-book", undefined, "dp-btn--primary dp-btn--lg")); }
        root.appendChild(actions);
    };

    var renderConfirmWithdraw = function (root, race) {
        var top = el("div", "dp-backrow");
        top.appendChild(button("‹ BACK TO RACE", "back", undefined, "dp-btn--ghost dp-btn--md"));
        root.appendChild(top);

        var hero = el("div", "dp-dhero");
        var heroText = el("div", "dp-dhero-text");
        heroText.appendChild(el("div", "dp-pill dp-pill--danger", "WITHDRAW"));
        heroText.appendChild(el("div", "dp-detail-series", race.series));
        heroText.appendChild(el("div", "dp-detail-track", trackOf(race) + " · " + clock(race.startTime)));
        hero.appendChild(heroText);
        root.appendChild(hero);

        root.appendChild(el("div", "dp-desc", "You'll give up your spot on the grid. You can register again while registration is still open."));
        var actions = el("div", "dp-actions dp-actions--row");
        actions.appendChild(button("KEEP MY SPOT", "back", undefined, "dp-btn--ghost dp-btn--lg dp-btn--half"));
        actions.appendChild(button("YES, WITHDRAW", "confirm-withdraw", undefined, "dp-btn--danger dp-btn--lg dp-btn--half"));
        root.appendChild(actions);
    };

    /** The small chip on the main menu: your next race, or how many are open. */
    var renderChip = function (root, now) {
        root.innerHTML = "";
        root.style.display = st.open ? "none" : "flex";
        root.setAttribute("data-action", "open-portal");
        var text = el("div", "dp-chip-text");
        var mine = st.doc ? booked() : null;
        if (!st.doc) {
            text.appendChild(el("div", "dp-chip-label", "DAILY RACES"));
            text.appendChild(el("div", "dp-chip-sub", "Waiting for the companion…"));
        } else if (mine) {
            text.appendChild(el("div", "dp-chip-label", "NEXT RACE · " + mine.series));
            text.appendChild(el("div", "dp-chip-time", countdown(Date.parse(mine.startTime) - now)));
        } else {
            var open = upcoming().filter(function (r) { return r.status === "open"; }).length;
            text.appendChild(el("div", "dp-chip-label", "DAILY RACES"));
            text.appendChild(el("div", "dp-chip-sub", open + " open for registration"));
        }
        if (st.doc && !online()) { text.appendChild(el("div", "dp-chip-sub dp-warn", "Companion not running")); }
        root.appendChild(text);
        if (mine && mine.raceServer && mine.raceServer.join) {
            root.appendChild(button("JOIN", "join-race", mine.id, "dp-btn--join dp-btn--sm dp-chip-join"));
        }
    };

    /** The full portal, opened from the chip or the game's DAILY RACING PORTAL tile. */
    var renderPortal = function (root, now) {
        root.innerHTML = "";
        root.style.display = st.open ? "flex" : "none";
        if (!st.open) { return; }

        var head = el("div", "dp-portal-head");
        head.appendChild(el("div", "dp-portal-title", "DAILY RACING PORTAL"));
        head.appendChild(ratingsEl());
        if (st.doc && !auth().authenticated) { head.appendChild(button("SIGN IN WITH STEAM", "sign-in", undefined, "dp-btn--ghost dp-btn--sm dp-head-btn")); }
        head.appendChild(button("CLOSE", "close", undefined, "dp-btn--ghost dp-btn--md dp-head-btn"));
        root.appendChild(head);

        if (!st.doc) {
            root.appendChild(el("div", "dp-note", "Waiting for the companion app… Start AC EVO from Steam so it runs alongside."));
            return;
        }
        banners(root);

        var cols = el("div", "dp-portal-body");
        var left = el("div", "dp-portal-list");
        left.appendChild(el("div", "dp-col-title", "UP NEXT"));
        renderList(left);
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

    var render = function () {
        var now = Date.now();
        if (st.chip) { renderChip(st.chip, now); }
        if (st.root) { renderPortal(st.root, now); }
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
            if (node === st.root || node === st.chip) { return; }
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
            st.open = false;
            render();
        }
    };

    var mount = function () {
        var css = document.createElement("link");
        css.rel = "stylesheet";
        css.type = "text/css";
        css.href = "dailyportal/portal.css";
        document.head.appendChild(css);

        st.chip = el("div", "dp-chip");
        st.chip.addEventListener("click", onClick);
        document.body.appendChild(st.chip);

        st.root = el("div", "dp-portal");
        st.root.addEventListener("click", onClick);
        document.body.appendChild(st.root);

        document.addEventListener("keydown", onKey, true);
        render();
        poll();
        hookTile();
        setInterval(hookTile, 500);
        setInterval(render, 1000);
        log("chip mounted");
    };

    if (document.body) { mount(); } else { document.addEventListener("DOMContentLoaded", mount); }
})();
