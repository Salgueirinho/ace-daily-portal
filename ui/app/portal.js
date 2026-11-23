/**
 * ACE Daily Portal -- the shared UI core.
 *
 * One script renders the whole portal into any root element. It runs in two places:
 *
 *   - a normal browser (ui/app/index.html), talking to the companion server over HTTP;
 *   - inside Assetto Corsa EVO (ui/ingame/dailyportal.js via the ACE UI App Loader),
 *     through a file bridge: the game's Coherent Gameface engine has no network access
 *     from a page (no WebSockets, XHR only reaches local files), see server/bridge.ts.
 *
 * Gameface is not a browser, so this file and portal.css keep to what it supports:
 * no CSS grid, no `gap`, no `text-transform` (labels are written in capitals instead),
 * no native <select>, no `Intl` (times are formatted by hand), and no `overflow: auto`
 * scrolling (the host passes a scroller in). Style follows the App Loader's conventions:
 * function expressions only, no classes, no `this`.
 */
(function () {
    "use strict";

    const MINUTE = 60000;
    const HOUR = 60 * MINUTE;
    const REQUEST_TIMEOUT_MS = 15000;
    const EVENTS_REFRESH_MS = 60000;
    const AUTH_REFRESH_MS = 30000;
    const TICK_MS = 1000;
    const TOAST_MS = 3500;

    const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

    /** Accent per car class; anything unknown gets a stable colour from its name. */
    const CLASS_TONES = {
        gt3: "red",
        gt4: "violet",
        gt2: "orange",
        roadster: "amber",
        touring: "blue",
        tcr: "blue",
        hypercar: "cyan",
        lmp: "cyan",
        formula: "green",
        road: "slate"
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

    const clockText = function (time) {
        const d = new Date(time);
        return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    };

    const startOfDay = function (time) {
        const d = new Date(time);
        d.setHours(0, 0, 0, 0);
        return d.getTime();
    };

    const dayText = function (time, now) {
        const diff = Math.round((startOfDay(time) - startOfDay(now)) / (24 * HOUR));
        if (diff === 0) {
            return "TODAY";
        }
        if (diff === 1) {
            return "TOMORROW";
        }
        const d = new Date(time);
        return DAYS[d.getDay()] + " " + d.getDate();
    };

    /** "IN 23 MIN", "IN 1 H 05" -- for schedule rows. */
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

    /** "05:12" or "1:05:12" -- for the big countdown. */
    const countdownText = function (ms) {
        const total = Math.max(0, Math.floor(ms / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = total % 60;
        return (h > 0 ? h + ":" + pad2(m) : pad2(m)) + ":" + pad2(s);
    };

    /** "NO DRIVERS YET", "1 DRIVER", "14 DRIVERS" */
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

    // ------------------------------------------------------------- transports

    const parseResponse = function (body) {
        if (!body || typeof body !== "object") {
            throw new Error("Empty response from the companion server");
        }
        if (body.success === false) {
            throw new Error(body.error || "Request failed");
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
        '  <header class="dp-header">',
        '    <div class="dp-brand">',
        '      <div class="dp-brand-mark"></div>',
        '      <div class="dp-brand-text">',
        '        <div class="dp-brand-title">DAILY PORTAL</div>',
        '        <div class="dp-brand-sub">ACEVO.GG DAILY RACING</div>',
        "      </div>",
        "    </div>",
        '    <div class="dp-header-right">',
        '      <div class="dp-clock" data-ref="clock">--:--</div>',
        '      <div class="dp-conn" data-ref="conn"><span class="dp-dot"></span><span data-ref="connText">CONNECTING</span></div>',
        '      <button class="dp-chip dp-chip--button" data-ref="auth" data-action="auth">LOGIN</button>',
        '      <button class="dp-icon-btn" data-action="refresh">REFRESH</button>',
        '      <button class="dp-icon-btn dp-icon-btn--close dp-only-game" data-action="close">CLOSE</button>',
        "    </div>",
        "  </header>",
        '  <section class="dp-hero" data-ref="hero"></section>',
        '  <nav class="dp-toolbar" data-ref="toolbar"></nav>',
        '  <div class="dp-scroll-wrap">',
        '    <div class="dp-scroll" data-ref="scroll">',
        '      <div class="dp-banner" data-ref="banner"></div>',
        '      <div class="dp-cards" data-ref="cards"></div>',
        "    </div>",
        '    <div class="dp-track" data-ref="track"><div class="dp-thumb" data-ref="thumb"></div></div>',
        "  </div>",
        '  <footer class="dp-footer">',
        '    <span data-ref="source">&nbsp;</span>',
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
     *   onNext     function ({ series, start } | null): the player's next booked race
     *   log        function (text)
     *
     * Returns { refresh, destroy, visible(on) }.
     */
    const mount = function (root, options) {
        const opts = options || {};
        const env = opts.env || "browser";
        const transport = opts.transport;
        const log = opts.log || function () {};

        const s = {
            races: [],
            auth: { authenticated: false },
            source: "",
            warning: "",
            updatedAt: 0,
            loading: true,
            loadError: "",
            conn: transport.name === "http" ? "online" : "connecting",
            filter: "all",
            classFilter: "",
            busy: {},
            modal: null,
            timers: [],
            destroyed: false,
            visible: true,
            cols: 0,
            scroller: null,
            unsubscribe: null,
            listeners: []
        };

        root.innerHTML = SHELL;
        const shell = root.querySelector(".dp-shell");
        shell.className += " dp-env-" + env;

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

        // ---------------------------------------------------------- requests

        const api = function (method, path, body) {
            return transport.request(method, path, body);
        };

        const toast = function (message, tone) {
            const el = document.createElement("div");
            el.className = "dp-toast dp-toast--" + (tone || "info");
            el.textContent = message;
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
                const was = Boolean(s.auth && s.auth.authenticated);
                const wasExpired = Boolean(s.auth && s.auth.expired);
                const wasSignIn = JSON.stringify((s.auth && s.auth.signIn) || null);
                s.auth = res.data || { authenticated: false };
                const signInChanged = JSON.stringify(s.auth.signIn || null) !== wasSignIn;
                const now = Boolean(s.auth.authenticated);
                renderHeader();

                if (now && !was && s.authKnown) {
                    // Signed in elsewhere (the browser page): pick it up without a click.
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
                s.authKnown = true;
            }).catch(function (e) {
                log("auth status failed: " + e.message);
            });
        };

        const loadEvents = function (quiet) {
            if (!quiet) {
                s.loading = s.races.length === 0;
                renderBody();
            }
            return api("GET", "/api/daily-races").then(function (res) {
                const races = Array.isArray(res.data) ? res.data : [];
                const key = JSON.stringify([races, res.source, res.warning]);
                s.changed = key !== s.dataKey || Boolean(s.loadError);
                s.dataKey = key;
                s.races = races;
                s.source = res.source || "";
                s.warning = res.warning || "";
                s.loadError = "";
                s.updatedAt = res.at || Date.now();
            }).catch(function (e) {
                s.changed = s.loadError !== e.message;
                s.loadError = e.message;
                log("events failed: " + e.message);
            }).then(function () {
                const first = s.loading;
                s.loading = false;
                // Frequent polls usually bring the same data: leave the DOM (and hover,
                // scroll position) alone unless something actually changed.
                if (first || s.changed || !quiet) {
                    renderAll();
                } else {
                    renderFooter();
                }
            });
        };

        const refresh = function () {
            if (transport.retry) {
                transport.retry();
            }
            return Promise.all([loadAuth(), loadEvents()]);
        };

        const setBusy = function (id, on) {
            if (on) {
                s.busy[id] = true;
            } else {
                delete s.busy[id];
            }
            renderBody();
        };

        const register = function (race, carId) {
            setBusy(race.id, true);
            return api("POST", "/api/daily-races/" + encodeURIComponent(race.id) + "/register", carId ? { carId: carId } : undefined)
                .then(function () {
                    toast("Registered for " + race.series + " at " + clockText(timeOf(race.startTime)), "success");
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
                    toast("Withdrew from " + race.series, "info");
                    return loadEvents(true);
                })
                .catch(function (e) {
                    toast(e.message, "error");
                })
                .then(function () {
                    setBusy(race.id, false);
                });
        };

        // ------------------------------------------------------------ modals

        const closeModal = function () {
            s.modal = null;
            refs.modal.className = "dp-modal";
            refs.modalBox.innerHTML = "";
        };

        const showModal = function (modal, html) {
            s.modal = modal;
            refs.modalBox.innerHTML = html;
            refs.modal.className = "dp-modal is-open";
        };

        const raceSummary = function (race) {
            const start = timeOf(race.startTime);
            return '<div class="dp-modal-race">' +
                '<div class="dp-modal-race-title">' + esc(race.series) + "</div>" +
                '<div class="dp-modal-race-sub">' + esc(race.track) + (race.trackLayout ? " &middot; " + esc(race.trackLayout) : "") +
                " &middot; " + dayText(start, Date.now()) + " " + clockText(start) + "</div></div>";
        };

        const openRegister = function (race) {
            showModal({ kind: "car", race: race, cars: null, carId: "" },
                '<div class="dp-modal-title">REGISTER</div>' + raceSummary(race) +
                '<div class="dp-modal-loading">LOADING CARS&hellip;</div>');

            api("GET", "/api/daily-races/" + encodeURIComponent(race.id) + "/register-form").then(function (res) {
                if (!s.modal || s.modal.race !== race) {
                    return;
                }
                const cars = (res.data && res.data.cars) || [];
                if (cars.length === 0) {
                    closeModal();
                    toast("No eligible cars for this race", "error");
                    return;
                }
                if (cars.length === 1) {
                    closeModal();
                    register(race, cars[0].id);
                    return;
                }
                s.modal.cars = cars;
                s.modal.carId = res.data.selectedCarId || cars[0].id;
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
                '<div class="dp-modal-title">CHOOSE YOUR CAR</div>' + raceSummary(m.race) +
                '<div class="dp-car-list">' + list + "</div>" +
                '<div class="dp-modal-actions">' +
                '<button class="dp-btn dp-btn--ghost" data-action="modal-cancel">CANCEL</button>' +
                '<button class="dp-btn dp-btn--primary" data-action="confirm-register">REGISTER</button>' +
                "</div>";
        };

        const openWithdraw = function (race) {
            showModal({ kind: "withdraw", race: race },
                '<div class="dp-modal-title">WITHDRAW?</div>' + raceSummary(race) +
                '<p class="dp-modal-text">Your grid slot will be released. You can register again while registration is open.</p>' +
                '<div class="dp-modal-actions">' +
                '<button class="dp-btn dp-btn--ghost" data-action="modal-cancel">KEEP MY SPOT</button>' +
                '<button class="dp-btn dp-btn--danger" data-action="confirm-withdraw">WITHDRAW</button>' +
                "</div>");
        };

        const renderLogin = function () {
            const authed = s.auth && s.auth.authenticated;
            const expired = !authed && s.auth && s.auth.expired;
            const opened = s.modal && s.modal.opened;
            let title;
            let body;
            let actions;

            if (authed) {
                title = "ACEVO.GG ACCOUNT";
                body = '<p class="dp-modal-text">Signed in to acevo.gg' + (s.auth.username ? " as <b>" + esc(s.auth.username) + "</b>" : "") +
                    ". Your real races and registrations are shown.</p>";
                actions = '<button class="dp-btn dp-btn--ghost" data-action="sign-out">SIGN OUT</button>' +
                    '<button class="dp-btn dp-btn--primary" data-action="modal-cancel">DONE</button>';
            } else {
                const signIn = (s.auth && s.auth.signIn) || {};
                const waiting = signIn.state === "opening" || signIn.state === "waiting";
                title = expired ? "SIGN-IN EXPIRED" : "SIGN IN TO ACEVO.GG";
                body = '<p class="dp-modal-text">' +
                    (expired ? "acevo.gg ended your session. " : "") +
                    "You can browse every race without signing in. To register, sign in with your Steam account: " +
                    "a sign-in window opens on your desktop" + (env === "game" ? " (Alt+Tab to it)" : "") +
                    ", you sign in on Steam's own page, and it closes by itself.</p>";
                if (waiting) {
                    body += '<div class="dp-waiting"><span class="dp-dot dp-dot--pulse"></span>WAITING FOR YOU IN THE SIGN-IN WINDOW&hellip;</div>';
                } else if (signIn.state === "failed" && signIn.message) {
                    body += '<div class="dp-banner dp-banner--error is-shown">' + esc(signIn.message) + "</div>";
                }
                body += '<p class="dp-modal-fine">Trouble with the window? <a href="#" data-action="open-login">Sign in another way</a>.</p>';
                actions = waiting
                    ? '<button class="dp-btn dp-btn--ghost" data-action="steam-cancel">CANCEL</button>' +
                      '<button class="dp-btn dp-btn--steam" disabled>WINDOW OPEN&hellip;</button>'
                    : '<button class="dp-btn dp-btn--ghost" data-action="modal-cancel">LATER</button>' +
                      '<button class="dp-btn dp-btn--steam" data-action="steam-login">' + (opened ? "TRY AGAIN" : "SIGN IN WITH STEAM") + "</button>";
            }

            refs.modalBox.innerHTML = '<div class="dp-modal-title">' + title + "</div>" + body +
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
                s.modal.opened = true;
                renderLogin();
                return;
            }
            api("POST", "/auth/open-browser").then(function () {
                toast("Sign-in page opened in your web browser", "info");
            }).catch(function (e) {
                toast(e.message, "error");
            });
            s.modal.opened = true;
            renderLogin();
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

        // ------------------------------------------------------------ render

        const renderHeader = function () {
            const authed = s.auth && s.auth.authenticated;
            const expired = !authed && s.auth && s.auth.expired;
            refs.auth.textContent = authed ? upper(s.auth.username || "ACEVO.GG CONNECTED") : expired ? "SIGN-IN EXPIRED" : "CONNECT ACEVO.GG";
            refs.auth.className = "dp-chip dp-chip--button " + (authed ? "dp-chip--ok" : expired ? "dp-chip--bad" : "dp-chip--warn");

            const connText = { online: "SERVER ONLINE", connecting: "CONNECTING", offline: "SERVER OFFLINE" };
            refs.connText.textContent = connText[s.conn] || upper(s.conn);
            refs.conn.className = "dp-conn dp-conn--" + s.conn;
        };

        const visibleRaces = function (now) {
            return s.races.filter(function (race) {
                return phaseOf(race, now) !== "finished";
            });
        };

        const renderHero = function (now) {
            const races = visibleRaces(now).slice().sort(function (a, b) {
                return timeOf(a.startTime) - timeOf(b.startTime);
            });
            const mine = races.filter(isMine)[0] ||
                races.filter(function (r) { return phaseOf(r, now) === "live" && r.registeredSplit; })[0];

            if (opts.onNext) {
                opts.onNext(mine ? { series: mine.series, start: timeOf(mine.startTime) } : null);
            }

            if (mine) {
                const start = timeOf(mine.startTime);
                const live = now >= start;
                refs.hero.className = "dp-hero dp-hero--mine dp-tone-" + toneFor(mine.carClass);
                refs.hero.innerHTML =
                    '<div class="dp-hero-main">' +
                    '<div class="dp-hero-kicker">' + (live ? "YOUR RACE IS LIVE" : "YOUR NEXT RACE") + "</div>" +
                    '<div class="dp-hero-title">' + esc(mine.series) + "</div>" +
                    '<div class="dp-hero-sub">' + [
                        esc(mine.track) + (mine.trackLayout ? " " + esc(mine.trackLayout) : ""),
                        mine.car ? esc(mine.car) : "",
                        driversText(mine.registeredCount),
                        mine.registeredSplit ? "SPLIT " + mine.registeredSplit : ""
                    ].filter(Boolean).join(" &middot; ") + "</div>" +
                    "</div>" +
                    '<div class="dp-hero-count">' +
                    '<div class="dp-hero-count-label">' + (live ? "STARTED" : "STARTS IN") + "</div>" +
                    '<div class="dp-hero-count-value" data-countdown="' + start + '">' + (live ? "LIVE" : countdownText(start - now)) + "</div>" +
                    '<div class="dp-hero-count-at">' + dayText(start, now) + " &middot; " + clockText(start) + "</div>" +
                    "</div>";
                return;
            }

            const next = races.filter(function (r) { return phaseOf(r, now) === "open"; })[0];
            if (next) {
                const start = timeOf(next.startTime);
                refs.hero.className = "dp-hero dp-hero--idle dp-tone-" + toneFor(next.carClass);
                refs.hero.innerHTML =
                    '<div class="dp-hero-main">' +
                    '<div class="dp-hero-kicker">NO RACE BOOKED &middot; NEXT OPEN</div>' +
                    '<div class="dp-hero-title">' + esc(next.series) + "</div>" +
                    '<div class="dp-hero-sub">' + esc(next.track) + " &middot; " + dayText(start, now) + " " + clockText(start) +
                    ' &middot; <span data-relative="' + start + '">' + relativeText(start - now) + "</span>" +
                    " &middot; " + driversText(next.registeredCount) + "</div>" +
                    "</div>" +
                    '<div class="dp-hero-cta">' + actionButton(next, "open", "dp-btn--lg") + "</div>";
                return;
            }

            refs.hero.className = "dp-hero dp-hero--empty";
            refs.hero.innerHTML = "";
        };

        const renderToolbar = function (now) {
            const races = visibleRaces(now);
            const counts = { all: races.length, open: 0, registered: 0 };
            const classes = [];
            races.forEach(function (r) {
                const phase = phaseOf(r, now);
                if (phase === "open") {
                    counts.open++;
                }
                if (isMine(r)) {
                    counts.registered++;
                }
                if (r.carClass && classes.indexOf(r.carClass) < 0) {
                    classes.push(r.carClass);
                }
            });
            classes.sort();

            const tab = function (key, label) {
                return '<button class="dp-tab' + (s.filter === key ? " is-active" : "") + '" data-action="filter" data-value="' + key + '">' +
                    label + '<span class="dp-tab-count">' + counts[key] + "</span></button>";
            };
            const chip = function (value, label, tone) {
                return '<button class="dp-filter-chip' + (s.classFilter === value ? " is-active" : "") +
                    (tone ? " dp-tone-" + tone : "") + '" data-action="class" data-value="' + esc(value) + '">' + label + "</button>";
            };

            refs.toolbar.innerHTML =
                '<div class="dp-tabs">' + tab("all", "ALL RACES") + tab("open", "OPEN") + tab("registered", "MY RACES") + "</div>" +
                '<div class="dp-class-chips">' + chip("", "ALL CLASSES", "") +
                classes.map(function (c) { return chip(c, esc(upper(c)), toneFor(c)); }).join("") + "</div>";
        };

        const actionButton = function (race, phase, extra) {
            const cls = extra ? " " + extra : "";
            if (s.busy[race.id]) {
                return '<button class="dp-btn dp-btn--ghost' + cls + '" disabled>WORKING&hellip;</button>';
            }
            if (phase === "registered") {
                return '<button class="dp-btn dp-btn--ghost' + cls + '" data-action="withdraw" data-id="' + esc(race.id) + '">WITHDRAW</button>';
            }
            if (phase === "open") {
                return '<button class="dp-btn dp-btn--primary' + cls + '" data-action="register" data-id="' + esc(race.id) + '">REGISTER</button>';
            }
            if (phase === "live") {
                return '<span class="dp-state dp-state--live">LIVE</span>';
            }
            if (phase === "scheduled") {
                const opens = timeOf(race.registrationOpens);
                return '<span class="dp-state">' + (opens ? "OPENS " + clockText(opens) : "NOT OPEN YET") + "</span>";
            }
            return '<span class="dp-state">CLOSED</span>';
        };

        const MAX_PIPS = 24;

        const pipsHtml = function (count) {
            let html = "";
            for (let i = 0; i < Math.min(count, MAX_PIPS); i++) {
                html += '<span class="dp-pip"></span>';
            }
            if (count > MAX_PIPS) {
                html += '<span class="dp-pip-more">+' + (count - MAX_PIPS) + "</span>";
            }
            return html || '<span class="dp-pip dp-pip--empty"></span>';
        };

        const rowStatusText = function (race, phase, now) {
            const start = timeOf(race.startTime);
            if (phase === "live") {
                return '<span class="dp-row-when is-live">RACING NOW</span>';
            }
            if (phase === "scheduled") {
                return '<span class="dp-row-when" data-relative="' + start + '">' + relativeText(start - now) + "</span>" +
                    '<span class="dp-row-flag dp-row-flag--muted">REGISTRATION NOT OPEN YET</span>';
            }
            if (phase === "closed") {
                return '<span class="dp-row-when">REG CLOSED &middot; <span data-relative="' + start + '">' + relativeText(start - now) + "</span></span>";
            }
            const closes = timeOf(race.registrationCloses);
            const soon = phase === "open" && closes && closes - now < 10 * MINUTE;
            return '<span class="dp-row-when' + (soon ? " is-soon" : "") + '" data-relative="' + start + '">' + relativeText(start - now) + "</span>" +
                (soon ? '<span class="dp-row-flag">CLOSING SOON</span>' : "");
        };

        const renderRow = function (race, now, group) {
            const sameTrack = group && group.track === race.track && group.trackLayout === race.trackLayout;
            const phase = phaseOf(race, now);
            const start = timeOf(race.startTime);
            const max = race.maxEntries || 0;
            const count = race.registeredCount || 0;
            const fill = max ? Math.min(100, Math.round((count / max) * 100)) : 0;
            const entries = max ? count + " / " + max + " DRIVERS" : driversText(count);
            const split = isMine(race) && race.registeredSplit ? " &middot; SPLIT " + race.registeredSplit : "";
            const where = race.trackLayout ? esc(upper(race.track)) + " " + esc(upper(race.trackLayout)) : esc(upper(race.track));
            // acevo.gg publishes a count but no grid size: a row of driver pips reads better than an empty meter.
            const pips = max
                ? '<div class="dp-meter"><div class="dp-meter-fill' + (fill >= 90 ? " is-full" : "") + '" style="width:' + fill + '%"></div></div>'
                : '<div class="dp-pips">' + pipsHtml(count) + "</div>";

            return '<li class="dp-row dp-row--' + phase + '">' +
                '<div class="dp-row-time"><div class="dp-row-clock">' + clockText(start) + '</div><div class="dp-row-day">' + dayText(start, now) + "</div></div>" +
                '<div class="dp-row-mid">' +
                '<div class="dp-row-line">' + rowStatusText(race, phase, now) + (isMine(race) ? '<span class="dp-row-flag dp-row-flag--mine">REGISTERED</span>' : "") + "</div>" +
                pips +
                '<div class="dp-row-entries"><span class="dp-row-drivers' + (count ? " has-drivers" : "") + '">' + entries + "</span>" + split +
                (race.track && !sameTrack ? ' <span class="dp-row-where">&middot; ' + where + "</span>" : "") + "</div>" +
                "</div>" +
                '<div class="dp-row-act">' + actionButton(race, phase) + "</div>" +
                "</li>";
        };

        const groupEvents = function (races) {
            const groups = {};
            const order = [];
            races.forEach(function (race) {
                const key = race.acevoEventId || race.series;
                if (!groups[key]) {
                    groups[key] = {
                        series: race.series,
                        car: race.car,
                        description: race.description,
                        conditions: race.conditions,
                        carClass: race.carClass,
                        track: race.track,
                        trackLayout: race.trackLayout,
                        durationMinutes: race.durationMinutes,
                        splits: race.splits,
                        ratingMin: race.gridRatingMin,
                        ratingMax: race.gridRatingMax,
                        thumbnail: race.thumbnail,
                        races: []
                    };
                    order.push(key);
                }
                groups[key].races.push(race);
            });
            return order.map(function (key) {
                const g = groups[key];
                g.races.sort(function (a, b) {
                    return timeOf(a.startTime) - timeOf(b.startTime);
                });
                return g;
            }).sort(function (a, b) {
                const aMine = a.races.some(isMine) ? 0 : 1;
                const bMine = b.races.some(isMine) ? 0 : 1;
                return aMine - bMine || timeOf(a.races[0].startTime) - timeOf(b.races[0].startTime);
            });
        };

        const renderCard = function (group, now) {
            const tone = toneFor(group.carClass);
            const facts = [];
            if (group.durationMinutes) {
                facts.push(group.durationMinutes + " MIN");
            }
            if (group.splits) {
                facts.push(group.splits + (group.splits === 1 ? " SPLIT" : " SPLITS"));
            }
            if (group.ratingMin || group.ratingMax) {
                facts.push("SR " + (group.ratingMin || 0) + "&ndash;" + (group.ratingMax || "&infin;"));
            }
            if (group.conditions) {
                facts.push(esc(upper(group.conditions)));
            }
            const waiting = group.races.reduce(function (sum, r) { return sum + (r.registeredCount || 0); }, 0);
            const logo = group.thumbnail && env === "browser"
                ? '<img class="dp-card-logo" src="' + esc(group.thumbnail) + '" alt="">'
                : '<div class="dp-card-logo dp-card-logo--class">' + esc(upper(group.carClass || group.series).slice(0, 4)) + "</div>";

            return '<article class="dp-card dp-tone-' + tone + (group.races.some(isMine) ? " is-mine" : "") + '">' +
                '<div class="dp-card-head">' + logo +
                '<div class="dp-card-titles">' +
                '<div class="dp-card-title">' + esc(group.series) + "</div>" +
                '<div class="dp-card-sub">' + esc(group.car || group.description || group.carClass) + "</div>" +
                "</div>" +
                '<div class="dp-card-total' + (waiting ? " has-drivers" : "") + '"><b>' + waiting + "</b>" + (waiting === 1 ? "DRIVER" : "DRIVERS") + "</div>" +
                "</div>" +
                '<div class="dp-card-meta">' +
                '<span class="dp-card-track">' + esc(group.track) + (group.trackLayout ? ' <span class="dp-dim">&middot; ' + esc(group.trackLayout) + "</span>" : "") + "</span>" +
                '<span class="dp-card-facts">' + facts.map(function (f) { return '<span class="dp-fact">' + f + "</span>"; }).join("") + "</span>" +
                "</div>" +
                '<ul class="dp-rows">' + group.races.map(function (r) { return renderRow(r, now, group); }).join("") + "</ul>" +
                "</article>";
        };

        const renderBanner = function () {
            if (s.loadError && s.races.length === 0) {
                const offlineHelp = s.conn === "offline"
                    ? "<p>Start <b>ACE Daily Portal</b> on this PC (the DailyPortal app you installed it with). The portal reconnects by itself.</p>"
                    : "";
                refs.banner.className = "dp-banner dp-banner--error is-shown";
                refs.banner.innerHTML = "<b>CAN'T REACH THE COMPANION SERVER</b><p>" + esc(s.loadError) + "</p>" + offlineHelp +
                    '<button class="dp-btn dp-btn--ghost" data-action="refresh">TRY AGAIN</button>';
                return;
            }
            if (s.warning) {
                refs.banner.className = "dp-banner dp-banner--warn is-shown";
                refs.banner.innerHTML = "<b>" + esc(s.warning) + "</b>";
                return;
            }
            refs.banner.className = "dp-banner";
            refs.banner.innerHTML = "";
        };

        const renderBody = function () {
            const now = Date.now();
            renderBanner();

            if (s.loading) {
                refs.cards.innerHTML = '<div class="dp-empty">LOADING RACES&hellip;</div>';
                syncScroll();
                return;
            }

            const races = visibleRaces(now).filter(function (race) {
                const phase = phaseOf(race, now);
                if (s.filter === "open" && phase !== "open") {
                    return false;
                }
                if (s.filter === "registered" && !isMine(race)) {
                    return false;
                }
                if (s.classFilter && race.carClass !== s.classFilter) {
                    return false;
                }
                return true;
            });

            if (races.length === 0) {
                const why = s.loadError ? "" :
                    s.filter === "registered" ? "YOU ARE NOT REGISTERED FOR ANY UPCOMING RACE" :
                    s.filter === "open" ? "NO RACES OPEN FOR REGISTRATION RIGHT NOW" :
                    "NO UPCOMING RACES";
                refs.cards.innerHTML = why ? '<div class="dp-empty">' + why + "</div>" : "";
            } else {
                refs.cards.innerHTML = groupEvents(races).map(function (g) { return renderCard(g, now); }).join("");
            }
            syncScroll();
        };

        const renderFooter = function () {
            const authed = s.auth && s.auth.authenticated;
            refs.source.innerHTML = s.updatedAt
                ? "LIVE FROM ACEVO.GG" + (authed ? "" : " &middot; BROWSING AS GUEST, SIGN IN TO REGISTER")
                : "&nbsp;";
            refs.updated.innerHTML = s.updatedAt ? "UPDATED " + clockText(s.updatedAt) + (env === "game" ? " &middot; VIA " + upper(transport.name) : "") : "&nbsp;";
        };

        const renderAll = function () {
            const now = Date.now();
            renderHeader();
            renderHero(now);
            renderToolbar(now);
            renderBody();
            renderFooter();
        };

        // -------------------------------------------------------- live clock

        const layoutColumns = function () {
            const width = refs.cards.clientWidth || root.clientWidth || 0;
            if (!width) {
                return;
            }
            // In rem so the column count follows the game's resolution scaling too. Measured
            // from a 10rem probe: Gameface's getComputedStyle does not report the cascade.
            const rem = (refs.remProbe.offsetWidth || 160) / 10;
            const remWidth = width / rem;
            const cols = remWidth >= 90 ? 3 : remWidth >= 52 ? 2 : 1;
            if (cols !== s.cols) {
                s.cols = cols;
                refs.cards.className = "dp-cards dp-cols-" + cols;
                syncScroll();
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
            refs.clock.textContent = clockText(now);

            Array.prototype.forEach.call(root.querySelectorAll("[data-countdown]"), function (el) {
                const at = Number(el.getAttribute("data-countdown"));
                el.textContent = now >= at ? "LIVE" : countdownText(at - now);
            });
            Array.prototype.forEach.call(root.querySelectorAll("[data-relative]"), function (el) {
                el.textContent = relativeText(Number(el.getAttribute("data-relative")) - now);
            });

            // Re-render only when some race changed phase (registration closed, race started...).
            const phaseKey = s.races.map(function (r) { return phaseOf(r, now); }).join(",");
            if (phaseKey !== lastPhaseKey) {
                lastPhaseKey = phaseKey;
                if (!s.loading) {
                    renderAll();
                }
            }
            layoutColumns();
            // Gameface lays out after our render; re-measure the hand-made scrollbar.
            syncScroll();
        };

        // ------------------------------------------------------------ events

        const findRace = function (id) {
            return s.races.filter(function (r) { return r.id === id; })[0];
        };

        const onClick = function (event) {
            let el = event.target;
            while (el && el !== root && !(el.getAttribute && el.getAttribute("data-action"))) {
                el = el.parentNode;
            }
            if (!el || el === root || el.disabled) {
                return;
            }
            const action = el.getAttribute("data-action");
            const id = el.getAttribute("data-id");
            const value = el.getAttribute("data-value");

            if (action === "refresh") {
                refresh();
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
                event.preventDefault();
                startLogin();
            } else if (action === "sign-out") {
                signOut();
            } else if (action === "filter") {
                s.filter = value;
                renderToolbar(Date.now());
                renderBody();
            } else if (action === "class") {
                s.classFilter = value || "";
                renderToolbar(Date.now());
                renderBody();
            } else if (action === "register") {
                const race = findRace(id);
                if (race && !(s.auth && s.auth.authenticated)) {
                    openLogin(); // browsing as a guest: sign in first
                } else if (race) {
                    openRegister(race);
                }
            } else if (action === "withdraw") {
                const race = findRace(id);
                if (race) {
                    openWithdraw(race);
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
            } else if (action === "modal-cancel") {
                closeModal();
            }
        };

        const onKey = function (event) {
            if (!s.visible) {
                return;
            }
            if (event.key === "Escape" || event.keyCode === 27) {
                if (s.modal) {
                    closeModal();
                    event.preventDefault();
                }
            }
        };

        listen(root, "click", onClick);
        listen(document, "keydown", onKey);
        if (env === "browser") {
            listen(window, "resize", layoutColumns);
        }

        if (transport.onStatus) {
            let wasOffline = false;
            s.unsubscribe = transport.onStatus(function (status) {
                s.conn = status;
                renderHeader();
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
                    renderBody();
                }
            });
        }

        if (opts.scroller) {
            s.scroller = opts.scroller({ body: refs.scroll, track: refs.track, thumb: refs.thumb });
            if (s.scroller) {
                shell.className += " dp-manual-scroll";
            }
        }

        renderAll();
        layoutColumns();
        tick();
        refresh();
        // A transport whose reads are local (the in-game file bridge) can afford to poll
        // often; over HTTP the server is asked less, and the login dialog polls faster.
        const cheap = Boolean(transport.cheapReads);
        let authTicks = 0;
        s.timers.push(setInterval(tick, TICK_MS));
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
        VERSION: "0.3.0",
        mount: mount,
        httpTransport: httpTransport,
        // exposed for tests
        _phaseOf: phaseOf,
        _countdownText: countdownText,
        _relativeText: relativeText
    };
})();
