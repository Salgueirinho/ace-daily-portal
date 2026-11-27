/**
 * DailyPortal -- the ACE UI App Loader adapter.
 *
 * Mounts the shared portal (portal.js) inside Assetto Corsa EVO. The app loads on every
 * UI page ("pages": ["*"]): in the car it lives in the HUD and the app drawer switches it
 * on and off; in the menus the loader puts it on <body>.
 *
 * Collapsed, it is a small launcher in a corner of the screen that also counts down to
 * your next booked race. Click it (or press the toggle key, F7 by default) to open the
 * full portal over the screen; CLOSE or the key again collapses it.
 *
 * Data comes from the companion server on this PC through a file bridge, because a page
 * in AC EVO has no network access at all (no WebSockets; XHR only reaches local files):
 *
 *   server -> game  the server keeps bridge.json in this app's folder up to date: a
 *                   heartbeat, a snapshot of races and sign-in state, and answers.
 *   game -> server  requests go into the game's own UI storage under
 *                   "dailyportal.outbox"; the engine saves it to ui_storage.uistorage at
 *                   once and the server watches that file.
 *
 * See src/server/bridge.ts for the measurements behind this.
 */
(function () {
    "use strict";

    if (!window.ACEUIAppLoader || !window.DailyPortal) {
        return;
    }

    const me = ACEUIAppLoader.app("dailyportal");
    const TICK_MS = 1000;

    const BRIDGE_FILE = "bridge.json";
    const OUTBOX_KEY = "dailyportal.outbox";
    const POLL_BUSY_MS = 250;      // a request is waiting for its answer
    const POLL_OPEN_MS = 1000;     // the portal is open
    const POLL_IDLE_MS = 5000;     // collapsed to the launcher
    const SERVER_SILENT_MS = 12000; // heartbeat is every 3 s; this long without one = offline
    const REQUEST_TIMEOUT_MS = 20000;

    /**
     * The file-bridge transport, with the same interface as DailyPortal.httpTransport.
     * Routine reads (race list, sign-in state) are answered from the latest snapshot
     * without a round trip; everything else goes through the outbox.
     */
    const createBridge = function (onNotification) {
        let markRead = null;
        const b = {
            // Settles after the first bridge.json read (a few ms): routine reads made on page
            // load wait for it and come from the snapshot instead of the outbox.
            firstRead: new Promise(function (resolve) { markRead = resolve; }),
            snapshot: null,
            written: 0,
            status: "connecting",
            listeners: [],
            pending: {},
            outbox: [],
            counter: 0,
            timer: 0,
            reading: false,
            active: false,
            closed: false
        };

        const setStatus = function (status) {
            if (b.status === status) {
                return;
            }
            b.status = status;
            me.log("companion server " + status);
            b.listeners.slice().forEach(function (fn) {
                fn(status);
            });
        };

        const writeOutbox = function () {
            const ok = ACEUIAppLoader.persist.writeStore(OUTBOX_KEY, { requests: b.outbox });
            if (!ok) {
                me.log("could not write the outbox: game storage unavailable");
            }
            return ok;
        };

        const settle = function (id, fn) {
            const p = b.pending[id];
            if (!p) {
                return;
            }
            delete b.pending[id];
            clearTimeout(p.timer);
            fn(p);
        };

        const onDocument = function (doc) {
            if (!doc || doc.server !== "ace-daily-portal") {
                return;
            }
            b.written = doc.written || 0;
            b.snapshot = doc.snapshot || null;
            setStatus(Date.now() - b.written < SERVER_SILENT_MS ? "online" : "offline");

            // Race notifications ride on the snapshot; the adapter de-duplicates ids.
            if (b.status === "online" && onNotification && doc.snapshot && doc.snapshot.notifications) {
                const events = doc.snapshot.notifications.events;
                if (Array.isArray(events)) {
                    events.forEach(function (event) {
                        onNotification(event);
                    });
                }
            }

            const answers = doc.responses || {};
            let answered = false;
            Object.keys(b.pending).forEach(function (id) {
                const answer = answers[id];
                if (!answer) {
                    return;
                }
                answered = true;
                settle(id, function (p) {
                    const body = answer.body;
                    if (!body || body.success === false) {
                        p.reject(new Error((body && body.error) || "Request failed (" + answer.status + ")"));
                    } else {
                        p.resolve(body);
                    }
                });
            });
            if (answered) {
                b.outbox = b.outbox.filter(function (r) { return b.pending[r.id]; });
                writeOutbox();
            }
        };

        const read = function () {
            if (b.reading || b.closed) {
                return;
            }
            b.reading = true;
            const xhr = new XMLHttpRequest();
            const done = function () {
                b.reading = false;
                markRead();
                schedule();
            };
            try {
                // A plain file name: the game's loose-file lookup refuses query strings.
                xhr.open("GET", me.base + BRIDGE_FILE);
                xhr.onload = function () {
                    if (xhr.status === 200 || (xhr.status === 0 && xhr.responseText)) {
                        try {
                            onDocument(JSON.parse(xhr.responseText));
                        } catch (e) {
                            // caught the server mid-write; the next read is whole
                        }
                    } else {
                        setStatus("offline"); // no bridge.json: the server never ran
                    }
                    done();
                };
                xhr.onerror = function () {
                    setStatus("offline");
                    done();
                };
                xhr.send();
            } catch (e) {
                done();
            }
        };

        const schedule = function () {
            if (b.closed) {
                return;
            }
            clearTimeout(b.timer);
            const busy = Object.keys(b.pending).length > 0;
            b.timer = setTimeout(read, busy ? POLL_BUSY_MS : b.active ? POLL_OPEN_MS : POLL_IDLE_MS);
        };

        const fromSnapshot = function (method, path) {
            if (method !== "GET" || !b.snapshot || b.status !== "online") {
                return null;
            }
            if (path === "/api/daily-races" && b.snapshot.races) {
                const races = b.snapshot.races;
                return { success: races.success !== false, data: races.data, source: races.source, warning: races.warning, at: b.written };
            }
            if (path === "/auth/status" && b.snapshot.auth) {
                return { success: true, data: b.snapshot.auth };
            }
            return null;
        };

        const send = function (method, path, body) {
            return new Promise(function (resolve, reject) {
                    const cached = fromSnapshot(method, path);
                    if (cached) {
                        resolve(cached);
                        return;
                    }
                    if (b.status === "offline") {
                        reject(new Error("The companion server is not running on this PC"));
                        return;
                    }
                    b.counter++;
                    const id = Date.now().toString(36) + "-" + b.counter + "-" + Math.floor(Math.random() * 1e6).toString(36);
                    b.pending[id] = {
                        resolve: resolve,
                        reject: reject,
                        timer: setTimeout(function () {
                            settle(id, function (p) {
                                p.reject(new Error("The companion server did not answer"));
                            });
                            b.outbox = b.outbox.filter(function (r) { return r.id !== id; });
                        }, REQUEST_TIMEOUT_MS)
                    };
                    b.outbox.push({ id: id, method: method, path: path, body: body, t: Date.now() });
                    if (!writeOutbox()) {
                        settle(id, function (p) {
                            p.reject(new Error("Game storage is not available on this screen"));
                        });
                        return;
                    }
                    schedule();
            });
        };

        read();

        return {
            name: "file bridge",
            cheapReads: true,
            request: function (method, path, body) {
                return b.firstRead.then(function () {
                    return send(method, path, body);
                });
            },
            onStatus: function (fn) {
                b.listeners.push(fn);
                fn(b.status);
                return function () {
                    b.listeners = b.listeners.filter(function (other) { return other !== fn; });
                };
            },
            retry: function () {
                read();
            },
            /** Poll faster while the portal is open. */
            setActive: function (on) {
                b.active = Boolean(on);
                if (b.active) {
                    read();
                }
            },
            close: function () {
                b.closed = true;
                clearTimeout(b.timer);
                Object.keys(b.pending).forEach(function (id) {
                    settle(id, function (p) {
                        p.reject(new Error("Portal closed"));
                    });
                });
            }
        };
    };

    const CORNERS = ["top-right", "top-left", "bottom-right", "bottom-left"];

    const options = ACEUIAppLoader.settings.define(me.name, [
        {
            key: "toggleKey",
            type: "key",
            label: "Open / close key",
            value: "F7",
            hint: "Click, then press the key you want"
        },
        {
            key: "corner",
            type: "choice",
            label: "Launcher position",
            value: "top-right",
            options: CORNERS,
            labels: { "top-right": "Top right", "top-left": "Top left", "bottom-right": "Bottom right", "bottom-left": "Bottom left" }
        },
        {
            key: "launcherInCar",
            type: "toggle",
            label: "Show launcher while driving",
            value: true
        },
        {
            key: "notifications",
            type: "toggle",
            label: "Race notifications",
            value: true,
            hint: "Server open, race start and registration opening"
        },
        {
            key: "autoUpdate",
            type: "toggle",
            label: "Install updates automatically",
            value: true,
            hint: "Downloads in the background; installs when the companion closes"
        },
        {
            key: "quitWithGame",
            type: "toggle",
            label: "Close companion with the game",
            value: true,
            hint: "Applies when the Steam launch option started it"
        }
    ]);

    const setting = function (key) {
        const value = ACEUIAppLoader.settings.get(me.name, key);
        return value === undefined ? options[key] : value;
    };

    const pad2 = function (n) {
        return n < 10 ? "0" + n : String(n);
    };

    const shortCountdown = function (ms) {
        const minutes = Math.max(0, Math.ceil(ms / 60000));
        if (minutes >= 60) {
            return Math.floor(minutes / 60) + "H " + pad2(minutes % 60);
        }
        return minutes + " MIN";
    };

    const isHud = function () {
        return ACEUIAppLoader.page === ACEUIAppLoader.HUD_PAGE;
    };

    // ----------------------------------------------------------------- joining
    //
    // How AC EVO itself joins a server from outside the server list (game log, a join
    // pushed by acevo.gg's backend):
    //
    //   EventServerRequestJoin 31.44.44.14:9623|901757
    //   [UIGameModeEvent]: command: "goto" parameters: "multiplayer.html"
    //       parameters: "multiplayer/serverlist/31.44.44.14:9623|901757" parameters: "false" parameters: "true"
    //   ... setting targetted server password
    //
    // The menu pages handle that UIGameModeEvent by opening the server list on that server
    // with its password set, so we raise the same event. Only from the main menus: in a
    // session (HUD, pit lane) the player has to leave first.

    const MENU_PAGES = ["menu.html", "multiplayer.html"];

    const joinFromGame = function (join) {
        const target = String(join || "").replace(/^join:/, "");
        if (!/^[\w.-]+:\d+\|/.test(target)) {
            return { ok: false };
        }
        if (MENU_PAGES.indexOf(ACEUIAppLoader.page) < 0) {
            return { ok: false, reason: "Leave the session first." };
        }
        if (!window.engine || typeof window.engine.trigger !== "function") {
            return { ok: false };
        }
        me.log("joining " + target.replace(/\|.*/, "|***"));
        window.engine.trigger("UIGameModeEvent", {
            command: "goto",
            parameters: ["multiplayer.html", "multiplayer/serverlist/" + target, "false", "true"]
        });
        return { ok: true };
    };

    const attach = function (root) {
        const st = {
            open: false,
            next: null,
            portal: null,
            transport: null,
            timer: 0,
            toastTimers: [],
            offs: [],
            lastConn: ""
        };

        // ------------------------------------------------------- companion settings
        //
        // autoUpdate and quitWithGame live in settings.json on the PC (the tray and the CLI
        // edit the same two flags). The game's settings panel is a third editor, so a change
        // is pushed over the bridge. Only keys that actually changed are sent: toggling one
        // must never overwrite the other with a stale value.

        const SERVER_SETTINGS = ["autoUpdate", "quitWithGame"];

        const storeValues = function () {
            const values = {};
            SERVER_SETTINGS.forEach(function (key) {
                values[key] = Boolean(setting(key));
            });
            return values;
        };

        let lastStoreValues = storeValues();

        const pushChangedSettings = function () {
            const current = storeValues();
            const patch = {};
            let changed = false;
            SERVER_SETTINGS.forEach(function (key) {
                if (current[key] !== lastStoreValues[key]) {
                    patch[key] = current[key];
                    changed = true;
                }
            });
            lastStoreValues = current;
            if (!changed || !st.transport) {
                return;
            }
            st.transport.request("POST", "/api/settings", patch).catch(function () {
                // the companion is offline; the next change tries again
            });
        };

        // Newer loaders expose a setter, so the panel can show what the companion really
        // has after a tray/CLI change. Without one, the panel keeps its own value and the
        // diff push above still keeps the server in step with what the player sees.
        const mirrorCompanionSettings = function () {
            const settingsApi = ACEUIAppLoader.settings;
            if (!st.transport || !settingsApi || typeof settingsApi.set !== "function" || settingsApi.set.length < 3) {
                return;
            }
            st.transport.request("GET", "/api/settings").then(function (res) {
                const data = (res && res.data) || {};
                SERVER_SETTINGS.forEach(function (key) {
                    if (typeof data[key] === "boolean" && Boolean(setting(key)) !== data[key]) {
                        settingsApi.set(me.name, key, data[key]);
                    }
                });
                lastStoreValues = storeValues();
            }).catch(function () {
                // no answer: keep the game's values
            });
        };

        root.innerHTML =
            '<div class="dpg-bar" data-ref="bar">' +
            '  <div class="dpg-launcher" data-ref="launcher">' +
            '    <span class="dpg-mark"><i></i><i></i><i></i></span>' +
            '    <span class="dpg-launcher-text">DAILY PORTAL</span>' +
            '    <span class="dpg-launcher-next" data-ref="next"></span>' +
            '    <span class="dpg-key" data-ref="key"></span>' +
            "  </div>" +
            "</div>" +
            '<div class="dpg-overlay" data-ref="overlay">' +
            '  <div class="dpg-window" data-ref="window"></div>' +
            "</div>" +
            '<div class="dpg-toasts" data-ref="app-toasts"></div>';

        const bar = root.querySelector("[data-ref=bar]");
        const launcher = root.querySelector("[data-ref=launcher]");
        const nextEl = root.querySelector("[data-ref=next]");
        const overlay = root.querySelector("[data-ref=overlay]");
        const win = root.querySelector("[data-ref=window]");

        const layoutLauncher = function () {
            const corner = CORNERS.indexOf(setting("corner")) >= 0 ? setting("corner") : "top-right";
            const hidden = !st.open && isHud() && !setting("launcherInCar");
            bar.className = "dpg-bar dpg-" + corner + (hidden || st.open ? " is-hidden" : "");
        };

        const keyEl = root.querySelector("[data-ref=key]");

        /** Collapsed: the launcher counts down to your race, amber in the last 5 minutes. */
        const renderLauncher = function () {
            const now = Date.now();
            if (st.next && st.next.serverOpen) {
                nextEl.textContent = "SERVER OPEN";
                nextEl.className = "dpg-launcher-next is-shown is-join";
            } else if (st.next && st.next.start) {
                const left = st.next.start - now;
                const live = left <= 0;
                nextEl.textContent = live ? "LIVE" : shortCountdown(left);
                nextEl.className = "dpg-launcher-next is-shown" + (live ? " is-live" : left < 5 * 60000 ? " is-soon" : "");
            } else {
                nextEl.textContent = "";
                nextEl.className = "dpg-launcher-next";
            }
            const key = String(setting("toggleKey") || "");
            keyEl.textContent = key.replace(/^Key/, "");
            keyEl.className = "dpg-key" + (key ? " is-shown" : "");
        };

        /**
         * The root sits at the top-left of whatever box the page gives it, and in the menus that
         * box starts some way in from the screen's corner. The overlay is screen-sized (vw/vh),
         * so it is moved back by that offset or its right and bottom edges run off the screen.
         */
        const pinOverlay = function () {
            if (typeof root.getBoundingClientRect !== "function") return;
            const box = root.getBoundingClientRect();
            overlay.style.left = -(box.left || 0) + "px";
            overlay.style.top = -(box.top || 0) + "px";
        };

        const setOpen = function (on) {
            st.open = Boolean(on);
            if (st.open) pinOverlay();
            overlay.className = "dpg-overlay" + (st.open ? " is-open" : "");
            layoutLauncher();
            if (st.transport) {
                st.transport.setActive(st.open);
            }
            if (st.portal) {
                st.portal.visible(st.open);
            }
            me.log(st.open ? "opened" : "closed");
        };

        // ------------------------------------------------------- notifications
        //
        // The server decides what is news and puts recent events in bridge.json. Ids are
        // remembered in localStorage so a page reload does not repeat a toast.

        const NOTIFIED_KEY = "dailyportal.notified";
        const toastsEl = root.querySelector("[data-ref=app-toasts]");
        let notified = [];
        try {
            const saved = JSON.parse(window.localStorage.getItem(NOTIFIED_KEY) || "[]");
            if (Array.isArray(saved)) {
                notified = saved.filter(function (id) { return typeof id === "string"; }).slice(-100);
            }
        } catch (e) {
            // storage unavailable: in-memory de-duplication still works for this page
        }

        const removeToast = function (el) {
            if (el && el.parentNode) {
                el.parentNode.removeChild(el);
            }
        };

        const rememberNotification = function (id) {
            notified.push(id);
            if (notified.length > 100) {
                notified = notified.slice(-100);
            }
            try {
                window.localStorage.setItem(NOTIFIED_KEY, JSON.stringify(notified));
            } catch (e) {
                // best effort
            }
        };

        const showNotification = function (event) {
            if (!event || typeof event.id !== "string" || !toastsEl) {
                return;
            }
            if (notified.indexOf(event.id) >= 0) {
                return;
            }
            rememberNotification(event.id);
            if (!setting("notifications")) {
                return;
            }

            const el = document.createElement("div");
            el.className = "dpg-toast" +
                (event.kind === "server-open" ? " dpg-toast--join" : event.kind === "starting" ? " dpg-toast--soon" : "");
            const title = document.createElement("div");
            title.className = "dpg-toast-title";
            title.textContent = String(event.title || "Daily Portal");
            const body = document.createElement("div");
            body.className = "dpg-toast-body";
            body.textContent = String(event.body || "");
            el.appendChild(title);
            el.appendChild(body);

            const timer = setTimeout(function () {
                removeToast(el);
            }, 9000);
            st.toastTimers.push(timer);
            el.addEventListener("click", function () {
                clearTimeout(timer);
                removeToast(el);
                setOpen(true);
            });

            toastsEl.appendChild(el);
            while (toastsEl.childNodes.length > 3) {
                removeToast(toastsEl.firstChild);
            }
            me.log("notification " + event.kind + " " + event.raceId);
        };

        st.transport = createBridge(showNotification);
        mirrorCompanionSettings();

        st.portal = DailyPortal.mount(win, {
            transport: st.transport,
            env: "game",
            // A gamepad driving the car would also drive this menu; in the HUD stay on the mouse.
            controller: !isHud(),
            log: me.log,
            onClose: function () {
                setOpen(false);
            },
            onNext: function (next) {
                st.next = next;
                renderLauncher();
            },
            joinServer: joinFromGame,
            scroller: function (parts) {
                return ACEUIAppLoader.scroll.attach({
                    body: parts.body,
                    track: parts.track,
                    thumb: parts.thumb,
                    nofitClass: "dp-nofit",
                    log: me.log
                });
            }
        });
        st.portal.visible(false);

        const onLauncher = function (e) {
            if (ACEUIAppLoader.otherButton && ACEUIAppLoader.otherButton(e)) {
                return;
            }
            setOpen(true);
        };
        launcher.addEventListener("click", onLauncher);
        st.offs.push(function () {
            launcher.removeEventListener("click", onLauncher);
        });

        st.offs.push(ACEUIAppLoader.keys.bind(function () { return setting("toggleKey"); }, function () {
            setOpen(!st.open);
        }));

        st.offs.push(ACEUIAppLoader.settings.onChange(me.name, function () {
            layoutLauncher();
            pushChangedSettings();
        }));

        st.timer = setInterval(renderLauncher, TICK_MS);

        layoutLauncher();
        renderLauncher();
        me.log("ready on " + ACEUIAppLoader.page + ", key " + setting("toggleKey"));

        return st;
    };

    const detach = function (st) {
        clearInterval(st.timer);
        (st.toastTimers || []).forEach(function (timer) { clearTimeout(timer); });
        st.offs.forEach(function (off) {
            if (typeof off === "function") {
                off();
            }
        });
        if (st.portal) {
            st.portal.destroy();
        }
        if (st.transport) {
            st.transport.close();
        }
    };

    me.mount(attach, detach);
}());
