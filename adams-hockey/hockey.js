/* ==========================================================================
   Adam's Hockey — a tiny 3-on-3 arcade hockey game. No dependencies, no build.

   The world is 1000 x 500 units. You are the home team (AHG, blue): you defend
   the left net and attack the right one. On a portrait screen the whole world
   is rotated a quarter turn so the rink runs up the phone.

   Sections: constants · helpers · audio · input · entities · rules · AI ·
             physics · game flow · rendering · UI · boot
   ========================================================================== */
(() => {
    'use strict';

    /* ----------------------------------------------------------------------
       Constants
       ---------------------------------------------------------------------- */

    const W = 1000, H = 500, CY = H / 2, TAU = Math.PI * 2;
    const CORNER = 120;          // radius of the rounded boards
    const GL = 56;               // goal line, measured from the end boards
    const GH = 62;               // half the width of the goal mouth
    const PR = 7;                // puck radius
    const SR = 15;               // skater radius
    const GRAD = 22;             // goalie radius
    const STICK = SR + PR + 1;   // how far in front of a skater the puck rides
    const GOALIE_OFFSET = 24;    // goalie stands this far in front of the goal line
    const GOALIE_RANGE = 48;     // how far off-centre the goalie can slide
    const PUCK_FRICTION = 0.42;  // fraction of puck speed left after one second
    const PICKUP_MAX = 560;      // faster than this and a puck can't be controlled
    const MARGIN = 26;           // art drawn outside the playing surface (boards, glow)

    // Neon team colours: main = the orb, light = rim/visor/trail, dark = shading, rgb = for glows
    const TEAMS = [
        { name: 'AHG', main: '#4f86ff', dark: '#142a78', light: '#b4cdff', rgb: '79,134,255' },
        { name: 'CPU', main: '#ff3f6c', dark: '#76112c', light: '#ffb0c3', rgb: '255,63,108' },
    ];

    // Simulation step. The game logic always advances in these fixed slices (120 per second)
    // and the renderer blends between the last two states, so motion looks the same on a
    // 60, 120 or 240 Hz screen and a slow frame never changes how the game plays.
    const STEP = 1 / 120;

    // CPU difficulty. Your own teammate and goalie always play at "normal".
    const DIFF = {
        easy:   { label: 'Rookie',   speed: 0.80, react: 0.55, aimErr: 0.17, check: 0.35, range: 250, gspeed: 230, gnoise: 34, greact: 0.26 },
        normal: { label: 'Pro',      speed: 0.92, react: 0.34, aimErr: 0.09, check: 0.60, range: 285, gspeed: 320, gnoise: 18, greact: 0.13 },
        hard:   { label: 'All-Star', speed: 1.00, react: 0.18, aimErr: 0.04, check: 0.85, range: 330, gspeed: 420, gnoise: 8,  greact: 0.08 },
    };

    // Net walls. The nets fill the gap between goal line and end boards, so the
    // puck can't hide behind them. Skaters also get a wall across the mouth.
    const NET = (() => {
        const side = (mirror) => {
            const X = (x) => (mirror ? W - x : x);
            const top = [X(0), CY - GH, X(GL), CY - GH];
            const bot = [X(0), CY + GH, X(GL), CY + GH];
            const mouth = [X(GL), CY - GH, X(GL), CY + GH];
            return { puck: [top, bot], skater: [top, bot, mouth] };
        };
        const l = side(false), r = side(true);
        return { puck: [...l.puck, ...r.puck], skater: [...l.skater, ...r.skater] };
    })();

    /* ----------------------------------------------------------------------
       Helpers
       ---------------------------------------------------------------------- */

    const $ = (sel) => document.querySelector(sel);
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const lerp = (a, b, t) => a + (b - a) * t;
    const rnd = (a, b) => a + Math.random() * (b - a);
    const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const dirOf = (team) => (team === 0 ? 1 : -1);          // +1 attacks right
    const attackX = (team) => (team === 0 ? W - GL : GL);
    const ownX = (team) => (team === 0 ? GL : W - GL);

    function angDiff(a, b) {
        let d = b - a;
        while (d > Math.PI) d -= TAU;
        while (d < -Math.PI) d += TAU;
        return d;
    }

    function distToSeg(px, py, ax, ay, bx, by) {
        const abx = bx - ax, aby = by - ay;
        const l2 = abx * abx + aby * aby || 1;
        const t = clamp(((px - ax) * abx + (py - ay) * aby) / l2, 0, 1);
        return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
    }

    function store(key, value) {
        try {
            if (value === undefined) return JSON.parse(localStorage.getItem(key));
            localStorage.setItem(key, JSON.stringify(value));
        } catch (e) { /* private mode etc.: just don't persist */ }
        return null;
    }

    /* ----------------------------------------------------------------------
       Audio — everything is synthesised, there are no sound files
       ---------------------------------------------------------------------- */

    const audio = { ctx: null, master: null, noise: null, muted: !!store('ahg-hockey-muted'), last: {} };

    function initAudio() {
        if (audio.ctx) {
            if (audio.ctx.state === 'suspended') audio.ctx.resume();
            return;
        }
        try {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return;
            const ctx = new AC();
            audio.ctx = ctx;
            audio.master = ctx.createGain();
            audio.master.gain.value = 0.5;
            audio.master.connect(ctx.destination);
            const len = ctx.sampleRate;
            audio.noise = ctx.createBuffer(1, len, ctx.sampleRate);
            const d = audio.noise.getChannelData(0);
            for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
        } catch (e) { audio.ctx = null; }
    }

    function tone(o) {
        if (!audio.ctx || audio.muted) return;
        const c = audio.ctx, t = c.currentTime + (o.delay || 0);
        const osc = c.createOscillator(), g = c.createGain();
        osc.type = o.type || 'sine';
        osc.frequency.setValueAtTime(o.f, t);
        if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + o.dur);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(o.vol || 0.2, t + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
        osc.connect(g); g.connect(audio.master);
        osc.start(t); osc.stop(t + o.dur + 0.03);
    }

    function noise(o) {
        if (!audio.ctx || audio.muted) return;
        const c = audio.ctx, t = c.currentTime + (o.delay || 0);
        const src = c.createBufferSource(), g = c.createGain();
        src.buffer = audio.noise;
        const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = o.hp || 400;
        const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = o.lp || 9000;
        g.gain.setValueAtTime(o.vol || 0.2, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + o.dur);
        src.connect(hp); hp.connect(lp); lp.connect(g); g.connect(audio.master);
        src.start(t, Math.random() * 0.5, o.dur + 0.05);
    }

    function gate(name, ms) {
        const now = performance.now();
        if (now - (audio.last[name] || 0) < ms) return false;
        audio.last[name] = now;
        return true;
    }

    const sfx = {
        shot(p)   { noise({ dur: 0.09, vol: 0.32, hp: 1400 }); tone({ f: 260 + p * 220, f2: 80, dur: 0.13, type: 'triangle', vol: 0.26 }); },
        pass()    { noise({ dur: 0.05, vol: 0.18, hp: 2600 }); tone({ f: 540, f2: 380, dur: 0.07, vol: 0.12 }); },
        pickup()  { if (gate('pickup', 90)) tone({ f: 700, f2: 900, dur: 0.05, vol: 0.07 }); },
        board(v)  { if (gate('board', 70)) { noise({ dur: 0.07, vol: clamp(v / 1000, 0.07, 0.38), hp: 250, lp: 2600 }); tone({ f: 150, f2: 70, dur: 0.09, type: 'square', vol: 0.07 }); } },
        hit()     { tone({ f: 120, f2: 42, dur: 0.24, vol: 0.6 }); noise({ dur: 0.2, vol: 0.4, lp: 1900 }); },
        whoosh()  { noise({ dur: 0.16, vol: 0.14, hp: 700, lp: 3200 }); },
        save()    { if (gate('save', 80)) { tone({ f: 820, f2: 430, dur: 0.1, type: 'square', vol: 0.12 }); noise({ dur: 0.05, vol: 0.24, hp: 2000 }); } },
        beep(go)  { tone({ f: go ? 1320 : 880, dur: go ? 0.32 : 0.12, type: 'square', vol: 0.12 }); },
        whistle() { tone({ f: 2500, f2: 2650, dur: 0.18, vol: 0.12 }); tone({ f: 2500, f2: 2650, dur: 0.3, vol: 0.12, delay: 0.24 }); },
        horn() {
            tone({ f: 196, dur: 1.5, type: 'sawtooth', vol: 0.26 });
            tone({ f: 199, dur: 1.5, type: 'sawtooth', vol: 0.22 });
            tone({ f: 392, dur: 1.4, type: 'square', vol: 0.06 });
        },
        buzzer()  { tone({ f: 140, dur: 1.1, type: 'sawtooth', vol: 0.3 }); tone({ f: 141.5, dur: 1.1, type: 'square', vol: 0.12 }); },
    };

    function buzz(ms) {
        if (!audio.muted && navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) { /* ignore */ } }
    }

    /* ----------------------------------------------------------------------
       View — canvas sizing, quality levels, and the world <-> screen mapping (with rotation)
       ---------------------------------------------------------------------- */

    const canvas = $('#hk-canvas');
    const cx = canvas.getContext('2d');
    const field = $('#hk-field');
    const view = { w: 0, h: 0, dpr: 1, rotated: false, follow: false, camX: W / 2, s: 1, m: [1, 0, 0, 1, 0, 0] };
    const rinkCv = document.createElement('canvas');     // the baked rink: floor, markings, nets, boards
    const trailCv = document.createElement('canvas');    // light-painting trails, in world space at half size
    const TRAIL_K = 0.5;
    trailCv.width = W * TRAIL_K; trailCv.height = H * TRAIL_K;
    const trailCx = trailCv.getContext('2d');
    trailCx.setTransform(TRAIL_K, 0, 0, TRAIL_K, 0, 0);

    // Quality levels. The frame governor in the main loop walks down this list when frames get
    // expensive (and back up when there is plenty of headroom). ?q=0|1|2 pins one for testing.
    const QUAL = [
        { dpr: 2,   parts: 720, led: true,  tail: 10, prism: true  },
        { dpr: 1.5, parts: 380, led: true,  tail: 6,  prism: false },
        { dpr: 1,   parts: 160, led: false, tail: 0,  prism: false },
    ];
    const qParam = new URLSearchParams(location.search).get('q');
    const fixedQ = qParam !== null && QUAL[Number(qParam)] ? Number(qParam) : -1;
    let q = fixedQ >= 0 ? fixedQ : 0;
    let QL = QUAL[q];

    // People who ask their system for less motion get no shake, zoom, slow-mo, hit-stop or flashes.
    const reduce = { on: false };
    if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
        reduce.on = mq.matches;
        const onChange = (e) => { reduce.on = e.matches; };
        if (mq.addEventListener) mq.addEventListener('change', onChange);
        else if (mq.addListener) mq.addListener(onChange);
    }

    function resize() {
        const r = field.getBoundingClientRect();
        const w = Math.max(120, Math.round(r.width)), h = Math.max(120, Math.round(r.height));
        const dpr = Math.min(QL.dpr, window.devicePixelRatio || 1);
        if (w === view.w && h === view.h && dpr === view.dpr) return;
        view.w = w; view.h = h; view.dpr = dpr;
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        // Fit the whole rink when that's comfortable (either way round). On a small portrait
        // screen the rink would be tiny, so turn it to run up the screen and let the camera
        // follow the puck instead, showing roughly 60-65% of the length at a time.
        const pad = 6, tw = W + 2 * MARGIN, th = H + 2 * MARGIN;
        const fitU = Math.min((w - 2 * pad) / tw, (h - 2 * pad) / th);
        const fitR = Math.min((w - 2 * pad) / th, (h - 2 * pad) / tw);
        if (Math.max(fitU, fitR) >= 0.5 || w >= h) {
            view.rotated = fitR > fitU; view.follow = false; view.s = Math.max(fitU, fitR);
        } else {
            view.rotated = true; view.follow = true;
            view.s = Math.min((w - 2 * pad) / th, (h - 2 * pad) / (0.6 * tw));
        }
        applyView();
        buildRink();
        buildSprites();
        gov.warm = Math.max(gov.warm, 30);   // a resize is expensive once; don't mistake it for a slow game
        G.dirty = true;
    }

    // World -> screen matrix [a, b, c, d, e, f]. Rotated: world +x runs up the screen.
    function applyView() {
        const { w, h, s } = view;
        if (view.rotated) {
            let camX = W / 2;
            if (view.follow) {
                const hr = (h / 2 - 6) / s;
                const lo = hr - MARGIN * 0.6, hi = W + MARGIN * 0.6 - hr;
                camX = lo < hi ? clamp(view.camX, lo, hi) : W / 2;
            }
            view.m = [0, -s, s, 0, (w - H * s) / 2, h / 2 + s * camX];
        } else {
            view.m = [s, 0, 0, s, (w - W * s) / 2, (h - H * s) / 2];
        }
    }

    // The follow camera eases towards where the puck is going, using the interpolated
    // (on-screen) positions and real frame time, so it glides at any frame rate.
    function updateCamera(dt) {
        if (!view.follow) return;
        let t = clamp(puck.rx + puck.vx * 0.25, 0, W);
        if (!G.demo) {
            // never let the skater you're driving drift out of frame
            const lim = ((view.h / 2) / view.s) * 0.78, hx = skaters[0][G.hi].rx;
            t = clamp(t, hx - lim, hx + lim);
        }
        view.camX += (t - view.camX) * (1 - Math.exp(-5 * dt));
        applyView();
    }

    /* ----------------------------------------------------------------------
       Input — keyboard + on-screen touch controls
       ---------------------------------------------------------------------- */

    const keys = new Set();
    const inp = { joy: { x: 0, y: 0 }, shootHeld: false, shootDown: false, shootUp: false, passDown: false, checkDown: false, switchDown: false };

    // (reused objects: this runs every simulation step, so it must not allocate)
    const kv = { x: 0, y: 0 }, mv = { x: 0, y: 0 };
    const keyVec = () => {
        let x = 0, y = 0;
        if (keys.has('ArrowLeft') || keys.has('KeyA')) x -= 1;
        if (keys.has('ArrowRight') || keys.has('KeyD')) x += 1;
        if (keys.has('ArrowUp') || keys.has('KeyW')) y -= 1;
        if (keys.has('ArrowDown') || keys.has('KeyS')) y += 1;
        if (x && y) { x *= Math.SQRT1_2; y *= Math.SQRT1_2; }
        kv.x = x; kv.y = y;
        return kv;
    };

    // Screen-space stick/keys -> world-space move vector (up on screen is always "up").
    function moveVec() {
        let sx = inp.joy.x, sy = inp.joy.y;
        if (!sx && !sy) { const k = keyVec(); sx = k.x; sy = k.y; }
        if (view.rotated) { mv.x = -sy; mv.y = sx; } else { mv.x = sx; mv.y = sy; }
        return mv;
    }

    const GAME_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

    function shootPress() { if (!inp.shootHeld) { inp.shootHeld = true; inp.shootDown = true; } }
    function shootRelease() { if (inp.shootHeld) { inp.shootHeld = false; inp.shootUp = true; } }

    window.addEventListener('keydown', (e) => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const c = e.code;
        if (inGame() && GAME_KEYS.has(c)) e.preventDefault();
        if (e.repeat) return;
        keys.add(c);
        switch (c) {
            case 'Space': case 'KeyJ': shootPress(); break;
            case 'KeyE': case 'KeyK': inp.passDown = true; break;
            case 'ShiftLeft': case 'ShiftRight': case 'KeyL': inp.checkDown = true; break;
            case 'KeyQ': inp.switchDown = true; break;
            case 'KeyP': case 'Escape': togglePause(); break;
            case 'KeyM': setMuted(!audio.muted); break;
            default: break;
        }
    });

    window.addEventListener('keyup', (e) => {
        keys.delete(e.code);
        if (e.code === 'Space' || e.code === 'KeyJ') shootRelease();
    });

    window.addEventListener('blur', () => {
        keys.clear();
        shootRelease();
        if (inGame()) pauseGame();
    });

    document.addEventListener('visibilitychange', () => { if (document.hidden && inGame()) pauseGame(); });

    function bindAction(el, down, up) {
        const end = () => { el.classList.remove('is-down'); if (up) up(); };
        el.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
            el.classList.add('is-down');
            down();
        });
        el.addEventListener('pointerup', end);
        el.addEventListener('pointercancel', end);
        el.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    function bindStick() {
        const pad = $('#hk-pad'), base = $('#hk-stick'), knob = $('#hk-knob');
        const RADIUS = 52;
        let id = null, ox = 0, oy = 0;

        const reset = () => {
            id = null; inp.joy.x = inp.joy.y = 0;
            base.style.left = base.style.top = '';
            knob.style.transform = '';
        };
        const move = (e) => {
            let dx = e.clientX - ox, dy = e.clientY - oy;
            const d = Math.hypot(dx, dy);
            if (d > RADIUS) { dx *= RADIUS / d; dy *= RADIUS / d; }
            knob.style.transform = `translate(${dx}px, ${dy}px)`;
            const m = Math.hypot(dx, dy) / RADIUS;
            if (m < 0.14) { inp.joy.x = inp.joy.y = 0; return; }
            inp.joy.x = (dx / RADIUS) / Math.max(m, 1e-6) * Math.min(1, m * 1.15);
            inp.joy.y = (dy / RADIUS) / Math.max(m, 1e-6) * Math.min(1, m * 1.15);
        };

        pad.addEventListener('pointerdown', (e) => {
            if (id !== null) return;
            e.preventDefault();
            id = e.pointerId;
            try { pad.setPointerCapture(id); } catch (err) { /* ignore */ }
            const r = pad.getBoundingClientRect();
            // the stick appears under the thumb, kept fully inside the pad
            const bx = clamp(e.clientX - r.left, 70, Math.max(70, r.width - 70));
            const by = clamp(e.clientY - r.top, 70, Math.max(70, r.height - 70));
            base.style.left = bx + 'px'; base.style.top = by + 'px';
            ox = r.left + bx; oy = r.top + by;
            move(e);
        });
        pad.addEventListener('pointermove', (e) => { if (e.pointerId === id) move(e); });
        pad.addEventListener('pointerup', (e) => { if (e.pointerId === id) reset(); });
        pad.addEventListener('pointercancel', (e) => { if (e.pointerId === id) reset(); });
    }

    /* ----------------------------------------------------------------------
       Entities and game state
       ---------------------------------------------------------------------- */

    const freshAI = () => ({ windup: 0, pass: 0, chk: 0, hold: 0, aimAng: 0, power: 0.8, rj: 0.85, aimDepth: 0.7 });

    function mkSkater(team, idx) {
        return {
            kind: 'skater', team, idx, inv: 1, r: SR,
            x: 0, y: 0, vx: 0, vy: 0, face: team === 0 ? 0 : Math.PI,
            mx: 0, my: 0, wantFace: null, speedMul: 1, human: false,
            dash: 0, stun: 0, charge: 0, charging: false,
            cdPickup: 0, cdCheck: 0, shield: 0, ai: freshAI(), aiDt: 0,
            // render-only: previous step (ox..), interpolated pose (rx..), trail point, squash, ghost timer
            ox: 0, oy: 0, of: 0, rx: 0, ry: 0, rf: 0, tx: 0, ty: 0, sq: 0, gt: 0,
        };
    }

    function mkGoalie(team) {
        return {
            kind: 'goalie', team, inv: 0, r: GRAD,
            baseX: team === 0 ? GL + GOALIE_OFFSET : W - GL - GOALIE_OFFSET,
            x: 0, y: CY, vx: 0, vy: 0, targetY: CY, think: 0, react: 0, noise: 0, seenShot: -1,
            ox: 0, oy: CY, rx: 0, ry: CY, hit: 0,
        };
    }

    const skaters = [[mkSkater(0, 0), mkSkater(0, 1)], [mkSkater(1, 0), mkSkater(1, 1)]];
    const allSkaters = [...skaters[0], ...skaters[1]];
    const goalies = [mkGoalie(0), mkGoalie(1)];
    const bodies = [...allSkaters, ...goalies];
    const puck = {
        x: W / 2, y: CY, px: W / 2, py: CY, vx: 0, vy: 0, carrier: null, freeT: 0, still: 0, lastTeam: 0, shotId: 0,
        ox: W / 2, oy: CY, rx: W / 2, ry: CY, flare: 0,
    };

    const settings = Object.assign({ diff: 'normal', len: 120 }, store('ahg-hockey-settings') || {});
    if (!DIFF[settings.diff]) settings.diff = 'normal';
    if (![60, 120, 180].includes(settings.len)) settings.len = 120;

    const G = {
        screen: 'menu',      // menu | game | end   (what the player is looking at)
        state: 'play',       // countdown | play | goal | over   (what the sim is doing)
        demo: true,          // the menu runs a CPU-vs-CPU game behind it
        paused: false,
        score: [0, 0], time: 120, ot: false,
        cd: 0, cdShown: -1, timer: 0, hi: 0, switchLock: 0, msgT: 0, endT: 0,
        stats: { sog: [0, 0], hits: [0, 0] },
        tk: 0,                                  // simulation step counter
        // presentation only (never read by the simulation):
        flash: [0, 0],                          // net lights, per net
        shake: 0, zoom: 0,                      // screen shake "trauma" (0..1) and zoom punch
        fx: 0, fxCol: 0,                        // full-screen colour flash and its colour
        boardFlash: 0, boardCol: 0, orbit: 0,   // board tube flash and orbit-light boost
        freeze: 0,                              // hit-stop: seconds of real time the sim is held
        ts: 1, tsT: 1,                          // time scale (slow-mo) now / target
        vt: 0, rt: 0, fadeAcc: 0, dirty: true,  // visual clock (follows time scale), real clock, misc
    };

    /* ----------------------------------------------------------------------
       Effects — particles, shockwaves, the LED floor, ghosts and screen messages.
       Everything is preallocated (typed arrays, no per-frame objects) so a busy
       moment can never make the garbage collector hitch the frame.
       ---------------------------------------------------------------------- */

    // palette: index -> css colour / "r,g,b"
    const C_HOME = 0, C_HOMEL = 1, C_AWAY = 2, C_AWAYL = 3, C_GREEN = 4, C_YELLOW = 5, C_WHITE = 6, C_ICE = 7;
    const COLS = ['#4f86ff', '#b4cdff', '#ff3f6c', '#ffb0c3', '#6dff5c', '#ffd23f', '#ffffff', '#bfeaff'];
    const RGB = ['79,134,255', '180,205,255', '255,63,108', '255,176,195', '109,255,92', '255,210,63', '255,255,255', '191,234,255'];
    const TEAM_C = [C_HOME, C_AWAY], TEAM_CL = [C_HOMEL, C_AWAYL];
    const CONFETTI = [C_AWAY, C_GREEN, C_HOME, C_YELLOW, C_WHITE];

    // --- particles (struct of arrays). kind 0 = additive spark, 1 = tumbling confetti
    const PMAX = 720;
    const PT = {
        n: 0,
        x: new Float32Array(PMAX), y: new Float32Array(PMAX), vx: new Float32Array(PMAX), vy: new Float32Array(PMAX),
        life: new Float32Array(PMAX), max: new Float32Array(PMAX), size: new Float32Array(PMAX),
        drag: new Float32Array(PMAX), grav: new Float32Array(PMAX), rot: new Float32Array(PMAX), vr: new Float32Array(PMAX),
        col: new Uint8Array(PMAX), kind: new Uint8Array(PMAX),
    };
    const PF = [PT.x, PT.y, PT.vx, PT.vy, PT.life, PT.max, PT.size, PT.drag, PT.grav, PT.rot, PT.vr, PT.col, PT.kind];

    function spawn(x, y, n, o) {
        const cap = Math.min(PMAX, QL.parts);
        const many = Array.isArray(o.color), nc = many ? o.color.length : 0;
        const kind = o.kind || 0, drag = o.drag || 0.2, grav = o.grav || 0;
        const spread = o.spread || 0.6, lo = o.min || 40, hi = o.max || 200;
        for (let i = 0; i < n && PT.n < cap; i++) {
            const a = o.dir !== undefined ? o.dir + rnd(-spread, spread) : rnd(0, TAU);
            const sp = rnd(lo, hi), life = rnd(o.life * 0.6, o.life), j = PT.n++;
            PT.x[j] = x; PT.y[j] = y; PT.vx[j] = Math.cos(a) * sp; PT.vy[j] = Math.sin(a) * sp;
            PT.life[j] = life; PT.max[j] = life; PT.size[j] = rnd(o.size * 0.6, o.size);
            PT.drag[j] = drag; PT.grav[j] = grav; PT.rot[j] = rnd(0, TAU); PT.vr[j] = rnd(-10, 10);
            PT.col[j] = many ? o.color[(Math.random() * nc) | 0] : o.color; PT.kind[j] = kind;
        }
    }

    function updateParts(dt) {
        for (let i = PT.n - 1; i >= 0; i--) {
            const l = PT.life[i] - dt;
            if (l <= 0) {
                const j = --PT.n;
                if (i !== j) for (let f = 0; f < PF.length; f++) PF[f][i] = PF[f][j];
                continue;
            }
            PT.life[i] = l;
            const f = Math.pow(PT.drag[i], dt);
            PT.vx[i] *= f; PT.vy[i] = PT.vy[i] * f + PT.grav[i] * dt;
            PT.x[i] += PT.vx[i] * dt; PT.y[i] += PT.vy[i] * dt; PT.rot[i] += PT.vr[i] * dt;
        }
    }

    // --- shockwave rings (they also ripple through the LED floor)
    const RMAX = 14;
    const RG = {
        n: 0, x: new Float32Array(RMAX), y: new Float32Array(RMAX), r: new Float32Array(RMAX), vr: new Float32Array(RMAX),
        life: new Float32Array(RMAX), max: new Float32Array(RMAX), w: new Float32Array(RMAX), col: new Uint8Array(RMAX),
    };
    const RF = [RG.x, RG.y, RG.r, RG.vr, RG.life, RG.max, RG.w, RG.col];

    function ring(x, y, col, r0, r1, life, w) {
        let j;
        if (RG.n < RMAX) j = RG.n++;
        else { j = 0; for (let i = 1; i < RMAX; i++) if (RG.life[i] < RG.life[j]) j = i; }
        RG.x[j] = x; RG.y[j] = y; RG.r[j] = r0; RG.vr[j] = (r1 - r0) / life;
        RG.life[j] = life; RG.max[j] = life; RG.w[j] = w || 3; RG.col[j] = col;
    }

    function updateRings(dt) {
        for (let i = RG.n - 1; i >= 0; i--) {
            const l = RG.life[i] - dt;
            if (l <= 0) {
                const j = --RG.n;
                if (i !== j) for (let f = 0; f < RF.length; f++) RF[f][i] = RF[f][j];
                continue;
            }
            RG.life[i] = l; RG.r[i] += RG.vr[i] * dt;
            if (QL.led) ledRing(RG.x[i], RG.y[i], RG.r[i], (l / RG.max[i]) * 0.9, RG.col[i]);
        }
    }

    // --- the LED floor: a 50 x 25 grid of dots that light up around movers and ripple outwards
    const LP = 20, LC = W / LP, LR = H / LP;
    const led = new Float32Array(LC * LR), ledC = new Uint8Array(LC * LR);

    function ledPoke(x, y, rad, e, col) {
        if (!QL.led) return;
        const i0 = Math.max(0, Math.floor((x - rad) / LP)), i1 = Math.min(LC - 1, Math.floor((x + rad) / LP));
        const j0 = Math.max(0, Math.floor((y - rad) / LP)), j1 = Math.min(LR - 1, Math.floor((y + rad) / LP));
        const r2 = rad * rad;
        for (let j = j0; j <= j1; j++) {
            const dy = (j + 0.5) * LP - y;
            for (let i = i0; i <= i1; i++) {
                const dx = (i + 0.5) * LP - x, d2 = dx * dx + dy * dy;
                if (d2 >= r2) continue;
                const v = e * (1 - Math.sqrt(d2) / rad), k = j * LC + i;
                if (v > led[k]) { led[k] = v; ledC[k] = col; }
            }
        }
    }

    function ledRing(x, y, r, e, col) {
        const band = 26, r0 = Math.max(0, r - band), r1 = r + band;
        const i0 = Math.max(0, Math.floor((x - r1) / LP)), i1 = Math.min(LC - 1, Math.floor((x + r1) / LP));
        const j0 = Math.max(0, Math.floor((y - r1) / LP)), j1 = Math.min(LR - 1, Math.floor((y + r1) / LP));
        for (let j = j0; j <= j1; j++) {
            const dy = (j + 0.5) * LP - y;
            for (let i = i0; i <= i1; i++) {
                const dx = (i + 0.5) * LP - x, d = Math.sqrt(dx * dx + dy * dy);
                if (d < r0 || d > r1) continue;
                const v = e * (1 - Math.abs(d - r) / band), k = j * LC + i;
                if (v > led[k]) { led[k] = v; ledC[k] = col; }
            }
        }
    }

    function updateLed(dt) {
        const f = Math.exp(-dt * 3.6);
        for (let k = 0; k < led.length; k++) { const v = led[k] * f; led[k] = v < 0.012 ? 0 : v; }
        // movers light the dots around them
        for (let i = 0; i < allSkaters.length; i++) {
            const s = allSkaters[i], sp = Math.min(1, Math.hypot(s.vx, s.vy) / 285);
            ledPoke(s.rx, s.ry, 46, 0.5 + 0.4 * sp, TEAM_C[s.team]);
        }
        ledPoke(goalies[0].rx, goalies[0].ry, 36, 0.4, C_HOME);
        ledPoke(goalies[1].rx, goalies[1].ry, 36, 0.4, C_AWAY);
        ledPoke(puck.rx, puck.ry, 42, 0.95, Math.hypot(puck.vx, puck.vy) > 420 ? C_WHITE : TEAM_CL[puck.lastTeam]);
    }

    // --- dash afterimages (a small ring buffer)
    const GN = 24;
    const GS = { i: 0, x: new Float32Array(GN), y: new Float32Array(GN), f: new Float32Array(GN), life: new Float32Array(GN), team: new Uint8Array(GN) };
    function ghost(s) {
        const j = GS.i; GS.i = (GS.i + 1) % GN;
        GS.x[j] = s.rx; GS.y[j] = s.ry; GS.f[j] = s.rf; GS.life[j] = 0.22; GS.team[j] = s.team;
    }

    // --- the puck's recent positions (sampled once per simulation step), for its comet tail
    const TN = 26;
    const TB = new Float32Array(TN * 2);
    let tbHead = 0, tbCount = 0;
    function pushTail(x, y) {
        TB[tbHead * 2] = x; TB[tbHead * 2 + 1] = y;
        tbHead = (tbHead + 1) % TN;
        if (tbCount < TN) tbCount++;
    }

    function clearTrails() {
        trailCx.save();
        trailCx.setTransform(1, 0, 0, 1, 0, 0);
        trailCx.clearRect(0, 0, trailCv.width, trailCv.height);
        trailCx.restore();
        tbCount = 0; tbHead = 0;
    }

    // Wipe every transient effect (new game, back to the menu).
    function clearFx() {
        PT.n = 0; RG.n = 0; led.fill(0); GS.life.fill(0);
        G.shake = G.zoom = G.fx = G.boardFlash = G.orbit = G.freeze = 0;
        G.ts = G.tsT = 1; G.flash[0] = G.flash[1] = 0;
        clearTrails();
    }

    // --- juice. These only touch presentation state; the simulation never reads it.
    const kick = (amt) => { if (!reduce.on) G.shake = Math.max(G.shake, amt); };      // screen shake
    const punch = (z) => { if (!reduce.on) G.zoom = Math.max(G.zoom, z); };           // zoom punch
    const hitStop = (sec) => { if (!reduce.on && !G.demo) G.freeze = Math.max(G.freeze, sec); };
    const slowMo = (scale) => { if (!reduce.on && !G.demo) G.ts = Math.min(G.ts, scale); };

    /* --- screen messages (GOAL!, countdown, ...) ------------------------------------------ */

    const msgEl = $('#hk-msg'), msgSpan = msgEl.querySelector('span'), msgBand = msgEl.querySelector('.hk-band');
    function msg(text, tone, sub, secs) {
        const span = msgSpan;
        span.innerHTML = '';
        span.appendChild(document.createTextNode(text));
        span.dataset.t = text;                       // the CSS colour-split layers copy this text
        if (sub) { const s = document.createElement('small'); s.textContent = sub; span.appendChild(s); }
        msgEl.className = 'hk-msg is-on is-' + (tone || 'neutral');
        // restart the slam animations (text and the colour band behind it)
        span.style.animation = 'none'; msgBand.style.animation = 'none';
        void span.offsetWidth;
        span.style.animation = ''; msgBand.style.animation = '';
        G.msgT = secs || 1.2;
    }
    const clearMsg = () => { msgEl.className = 'hk-msg'; G.msgT = 0; };

    /* ----------------------------------------------------------------------
       Collisions
       ---------------------------------------------------------------------- */

    // Keep a circle inside the rounded boards. Returns the impact speed (0 if none).
    function collideBoards(e, r, rest) {
        let nx = 0, ny = 0, hit = false;
        const cxs = e.x < CORNER ? CORNER : e.x > W - CORNER ? W - CORNER : null;
        const cys = e.y < CORNER ? CORNER : e.y > H - CORNER ? H - CORNER : null;
        if (cxs !== null && cys !== null) {
            const dx = e.x - cxs, dy = e.y - cys, d = Math.hypot(dx, dy), lim = CORNER - r;
            if (d > lim) { nx = dx / d; ny = dy / d; e.x = cxs + nx * lim; e.y = cys + ny * lim; hit = true; }
        } else if (e.x < r) { e.x = r; nx = -1; hit = true; }
        else if (e.x > W - r) { e.x = W - r; nx = 1; hit = true; }
        else if (e.y < r) { e.y = r; ny = -1; hit = true; }
        else if (e.y > H - r) { e.y = H - r; ny = 1; hit = true; }
        if (!hit) return 0;
        const vn = e.vx * nx + e.vy * ny;
        if (vn > 0) { e.vx -= (1 + rest) * vn * nx; e.vy -= (1 + rest) * vn * ny; return vn; }
        return 0;
    }

    // Push a circle out of a thick line segment (net walls, posts at the ends).
    // With a reference point (where the circle was last step) the wall is treated as
    // one-sided: a puck that got shoved across it is put back on the side it came from.
    function collideSeg(e, r, s, thick, rest, rx, ry) {
        const [ax, ay, bx, by] = s;
        const abx = bx - ax, aby = by - ay, l2 = abx * abx + aby * aby;
        const t0 = ((e.x - ax) * abx + (e.y - ay) * aby) / l2;
        const t = clamp(t0, 0, 1);
        const px = ax + abx * t, py = ay + aby * t;
        let dx = e.x - px, dy = e.y - py;
        const min = r + thick, d2 = dx * dx + dy * dy;
        if (d2 >= min * min) return 0;
        let nx, ny;
        if (rx !== undefined && t0 > 0 && t0 < 1) {
            const len = Math.sqrt(l2);
            nx = -aby / len; ny = abx / len;
            if ((rx - ax) * nx + (ry - ay) * ny < 0) { nx = -nx; ny = -ny; }
        } else {
            let d = Math.sqrt(d2);
            if (d < 1e-6) { dx = -aby; dy = abx; d = Math.hypot(dx, dy); }
            nx = dx / d; ny = dy / d;
        }
        e.x = px + nx * min; e.y = py + ny * min;
        const vn = e.vx * nx + e.vy * ny;
        if (vn < 0) { e.vx -= (1 + rest) * vn * nx; e.vy -= (1 + rest) * vn * ny; return -vn; }
        return 0;
    }

    function pairCollide(a, b) {
        const dx = b.x - a.x, dy = b.y - a.y, min = a.r + b.r;
        const d2 = dx * dx + dy * dy;
        if (d2 >= min * min) return;
        const d = Math.sqrt(d2) || 0.001;
        const nx = dx / d, ny = dy / d, inv = a.inv + b.inv;
        if (!inv) return;
        const over = min - d;
        a.x -= nx * over * (a.inv / inv); a.y -= ny * over * (a.inv / inv);
        b.x += nx * over * (b.inv / inv); b.y += ny * over * (b.inv / inv);
        const vn = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (vn < 0) {
            const j = -(1.3) * vn / inv;
            a.vx -= j * a.inv * nx; a.vy -= j * a.inv * ny;
            b.vx += j * b.inv * nx; b.vy += j * b.inv * ny;
        }
        if (a.kind === 'skater' && b.kind === 'skater' && a.team !== b.team) {
            if (a.dash > 0 && b.stun <= 0) bodyCheck(a, b, nx, ny);
            else if (b.dash > 0 && a.stun <= 0) bodyCheck(b, a, -nx, -ny);
        }
    }

    function bodyCheck(att, vic, nx, ny) {
        vic.stun = 0.8; vic.charging = false; vic.charge = 0;
        vic.vx += nx * 380; vic.vy += ny * 380;
        att.dash = 0; att.vx *= 0.45; att.vy *= 0.45;
        if (puck.carrier === vic) {
            puck.carrier = null; puck.freeT = 0;
            const a = Math.atan2(ny, nx) + rnd(-0.9, 0.9);
            puck.vx = Math.cos(a) * 250 + vic.vx * 0.3; puck.vy = Math.sin(a) * 250 + vic.vy * 0.3;
            vic.cdPickup = 0.7;
        }
        G.stats.hits[att.team]++;
        const hx = (att.x + vic.x) / 2, hy = (att.y + vic.y) / 2;
        att.sq = 0.6; vic.sq = 1;
        kick(0.5); punch(0.025); hitStop(0.075);
        spawn(hx, hy, 22, { dir: Math.atan2(ny, nx), spread: 1.7, min: 70, max: 320, life: 0.55, size: 3.4, color: [C_WHITE, TEAM_CL[att.team], TEAM_CL[vic.team]] });
        ring(hx, hy, C_WHITE, 8, 120, 0.4, 4);
        ledPoke(hx, hy, 70, 1, C_WHITE);
        sfx.hit();
        if (!G.demo && (att.human || vic.human)) buzz(25);
    }

    /* ----------------------------------------------------------------------
       Puck handling: pick up, carry, shoot, pass, steal
       ---------------------------------------------------------------------- */

    function takePuck(s) {
        puck.carrier = s; puck.lastTeam = s.team; puck.freeT = 0;
        s.shield = 0.35; s.charging = false; s.charge = 0;
        ring(s.x, s.y, TEAM_CL[s.team], SR, SR + 22, 0.24, 2.4);
        sfx.pickup();
    }

    function release(s, ang, speed, cd) {
        const p = puck;
        p.carrier = null; p.freeT = 0; p.lastTeam = s.team; p.shotId++;
        p.x = s.x + Math.cos(ang) * (STICK + 1);
        p.y = s.y + Math.sin(ang) * (STICK + 1);
        p.vx = Math.cos(ang) * speed + s.vx * 0.2;
        p.vy = Math.sin(ang) * speed + s.vy * 0.2;
        s.cdPickup = cd; s.charging = false; s.charge = 0;
    }

    // Snap the aim into the goal mouth when you're roughly facing it.
    function assistAim(s) {
        const gx = attackX(s.team), dx = Math.cos(s.face), dy = Math.sin(s.face);
        if (dx * dirOf(s.team) < 0.12) return s.face;
        const yHit = s.y + dy * ((gx - s.x) / dx);
        if (Math.abs(yHit - CY) > GH + 40) return s.face;
        const ty = clamp(yHit, CY - GH + 14, CY + GH - 14);
        return Math.atan2(ty - s.y, gx - s.x);
    }

    function shoot(s, charge, ang) {
        if (puck.carrier !== s) return false;
        release(s, ang, 470 + 560 * charge, 0.4);
        const cxa = Math.cos(ang);
        if (cxa * dirOf(s.team) > 0.05) {
            const yHit = puck.y + Math.sin(ang) * ((attackX(s.team) - puck.x) / cxa);
            if (Math.abs(yHit - CY) < GH + 8) G.stats.sog[s.team]++;
        }
        sfx.shot(charge);
        const hot = charge > 0.55;
        spawn(puck.x, puck.y, hot ? 16 : 7, { dir: ang + Math.PI, spread: 0.7, min: 50, max: hot ? 300 : 170, life: 0.4, size: 2.6, color: [C_WHITE, TEAM_CL[s.team]] });
        puck.flare = 1;
        if (hot) { ring(puck.x, puck.y, TEAM_CL[s.team], 6, 54, 0.3, 3); kick(0.12 + 0.2 * charge); }
        return true;
    }

    // Returns true when the pass was aimed at the teammate.
    function pass(s, force) {
        if (puck.carrier !== s) return false;
        const m = skaters[s.team][1 - s.idx];
        const a = Math.atan2(m.y - s.y, m.x - s.x);
        let ang = s.face, speed = 560, toMate = false;
        if (force || (Math.abs(angDiff(s.face, a)) < 1.0 && m.stun <= 0)) {
            const tx = m.x + m.vx * 0.3, ty = m.y + m.vy * 0.3;
            ang = Math.atan2(ty - s.y, tx - s.x);
            speed = clamp(2.0 * Math.hypot(tx - s.x, ty - s.y) + 100, 380, 760);
            toMate = true;
        }
        release(s, ang, speed, 0.3);
        sfx.pass();
        return toMate;
    }

    function doCheck(s) {
        if (s.stun > 0 || s.cdCheck > 0 || s.dash > 0) return;
        s.dash = 0.22; s.cdCheck = 1.2; s.charging = false; s.charge = 0;
        s.vx += Math.cos(s.face) * 540; s.vy += Math.sin(s.face) * 540;
        spawn(s.x, s.y, 10, { dir: s.face + Math.PI, spread: 0.5, min: 60, max: 240, life: 0.42, size: 2.8, color: [C_WHITE, TEAM_CL[s.team]] });
        ring(s.x, s.y, TEAM_CL[s.team], SR, SR + 40, 0.28, 3);
        sfx.whoosh();
    }

    // Boards and net walls for the puck. Run after anything that can shove it around.
    function puckWalls(p, inNet) {
        const bi = collideBoards(p, PR, p.carrier ? 0 : inNet ? 0.05 : 0.78);
        if (bi > 140 && !p.carrier) {
            sfx.board(bi);
            ledPoke(p.x, p.y, 60, clamp(bi / 650, 0.35, 1), C_ICE);
            if (bi > 320) {
                spawn(p.x, p.y, 5, { min: 30, max: 140, life: 0.32, size: 2.2, color: [C_WHITE, C_ICE] });
                if (bi > 560) kick(0.14);
            }
        }
        for (const sg of NET.puck) {
            const ni = collideSeg(p, PR, sg, 2, p.carrier ? 0 : 0.35, p.px, p.py);
            if (ni > 200 && !p.carrier) sfx.board(ni * 0.6);
        }
    }

    function updatePuck(dt) {
        const p = puck;
        const c = p.carrier;
        let inNet = false;
        if (c) {
            const tx = c.x + Math.cos(c.face) * STICK, ty = c.y + Math.sin(c.face) * STICK;
            const k = 1 - Math.exp(-24 * dt);
            p.x += (tx - p.x) * k; p.y += (ty - p.y) * k;
            p.vx = c.vx; p.vy = c.vy; p.freeT = 0;
        } else {
            p.freeT += dt;
            inNet = (p.x < GL || p.x > W - GL) && Math.abs(p.y - CY) < GH;
            const f = Math.pow(inNet ? 0.002 : PUCK_FRICTION, dt);
            p.vx *= f; p.vy *= f;
            if (p.vx * p.vx + p.vy * p.vy < 36) { p.vx = 0; p.vy = 0; }
            p.x += p.vx * dt; p.y += p.vy * dt;
        }
        puckWalls(p, inNet);
        if (c && Math.hypot(p.x - c.x, p.y - c.y) > STICK + 22) { p.carrier = null; c.cdPickup = 0.3; }

        // goalies: they deflect pucks and strip anyone who dribbles into them
        for (const g of goalies) {
            if (p.carrier && p.carrier.team === g.team) continue;   // your own goalie never strips you
            const dx = p.x - g.x, dy = p.y - g.y, min = g.r + PR;
            if (dx * dx + dy * dy >= min * min) continue;
            const out = g.team === 0 ? 1 : -1;
            const d = Math.hypot(dx, dy) || 0.001;
            let nx = dx / d, ny = dy / d;
            // never bounce the puck back towards the goal line: tilt the normal out into the rink
            if (nx * out < 0.25) { nx = out * 0.25; ny = (ny >= 0 ? 1 : -1) * Math.sqrt(1 - 0.0625); }
            const sp0 = Math.hypot(p.vx, p.vy);
            if (p.carrier) { p.carrier.cdPickup = 0.5; p.carrier = null; p.freeT = 0; p.vx = nx * 260; p.vy = ny * 260; }
            p.x = g.x + nx * min; p.y = g.y + ny * min;
            const vn = (p.vx - g.vx) * nx + (p.vy - g.vy) * ny;
            if (vn < 0) {
                p.vx -= 1.5 * vn * nx; p.vy -= 1.5 * vn * ny;
                if (p.vx * out < 130) p.vx = out * (130 + rnd(0, 120));
                if (sp0 > 280) {
                    sfx.save(); g.hit = 1;
                    spawn(p.x, p.y, 7, { min: 40, max: 190, life: 0.34, size: 2.4, color: [C_WHITE, TEAM_CL[g.team]] });
                    if (sp0 > 520) { ring(p.x, p.y, TEAM_CL[g.team], 4, 40, 0.26, 2.6); kick(0.2); hitStop(0.035); }
                }
            }
            // a slow puck sitting on the goalie gets cleared
            if (Math.hypot(p.vx, p.vy) < 140) { p.vx = out * rnd(260, 380); p.vy = rnd(-160, 160); }
        }

        // skaters: pick up loose pucks, strip a carrier, or deflect a hard shot
        const sp = Math.hypot(p.vx, p.vy);
        if (p.carrier) {
            for (const o of skaters[1 - p.carrier.team]) {
                if (o.stun > 0 || o.cdPickup > 0 || p.carrier.shield > 0) continue;
                const tipx = o.x + Math.cos(o.face) * STICK, tipy = o.y + Math.sin(o.face) * STICK;
                if (Math.hypot(p.x - tipx, p.y - tipy) < 17 || Math.hypot(p.x - o.x, p.y - o.y) < SR + PR + 3) {
                    p.carrier.cdPickup = 0.5; p.carrier.charging = false; p.carrier.charge = 0;
                    takePuck(o);
                    break;
                }
            }
        } else {
            for (const s of allSkaters) {
                const dx = p.x - s.x, dy = p.y - s.y, d = Math.hypot(dx, dy);
                const tipx = s.x + Math.cos(s.face) * STICK, tipy = s.y + Math.sin(s.face) * STICK;
                if (s.cdPickup <= 0 && s.stun <= 0 && sp < PICKUP_MAX &&
                    (Math.hypot(p.x - tipx, p.y - tipy) < 16 || d < SR + PR + 4)) {
                    takePuck(s);
                    break;
                }
                if (d < SR + PR) {
                    const nx = dx / (d || 1), ny = dy / (d || 1);
                    p.x = s.x + nx * (SR + PR); p.y = s.y + ny * (SR + PR);
                    const vn = (p.vx - s.vx) * nx + (p.vy - s.vy) * ny;
                    if (vn < 0) { p.vx -= 1.55 * vn * nx; p.vy -= 1.55 * vn * ny; if (sp > 300) sfx.save(); }
                }
            }
        }
        puckWalls(p, inNet);
    }

    /* ----------------------------------------------------------------------
       Skater and goalie movement
       ---------------------------------------------------------------------- */

    function integrateSkater(s, dt) {
        s.cdCheck -= dt; s.cdPickup -= dt; s.shield -= dt;
        if (s.stun > 0) s.stun -= dt;
        if (s.dash > 0) s.dash -= dt;
        const stunned = s.stun > 0;
        let ix = stunned ? 0 : s.mx, iy = stunned ? 0 : s.my;
        const mag = Math.hypot(ix, iy);
        if (mag > 1) { ix /= mag; iy /= mag; }
        const moving = mag > 0.05;

        let vmax = 285 * s.speedMul;
        if (s.charging) vmax *= 0.62;
        if (s.dash > 0) vmax = 660;
        const sp0 = Math.hypot(s.vx, s.vy);

        if (s.dash <= 0) {
            if (moving) {
                s.vx += ix * 1600 * dt; s.vy += iy * 1600 * dt;
                // lateral grip: skates bite sideways, so turns feel crisp, not floaty
                const nx = ix / mag, ny = iy / mag;
                const par = s.vx * nx + s.vy * ny;
                const g = Math.pow(0.02, dt);
                s.vx = par * nx + (s.vx - par * nx) * g;
                s.vy = par * ny + (s.vy - par * ny) * g;
            } else {
                const f = Math.pow(stunned ? 0.35 : 0.08, dt);
                s.vx *= f; s.vy *= f;
            }
        }
        // Top speed. Speed left over from a dash bleeds off smoothly, but acceleration
        // itself can never push you past the limit.
        const sp1 = Math.hypot(s.vx, s.vy);
        const allowed = sp0 > vmax ? vmax + (sp0 - vmax) * Math.pow(0.02, dt) : vmax;
        if (sp1 > allowed) { const k = allowed / sp1; s.vx *= k; s.vy *= k; }

        // facing follows the stick (or the CPU's chosen aim)
        if (!stunned && s.dash <= 0) {
            let target = s.wantFace;
            if (target === null) target = moving ? Math.atan2(iy, ix) : s.face;
            const rate = (s.charging ? 7 : 13) * dt;
            s.face += clamp(angDiff(s.face, target), -rate, rate);
            if (s.face > Math.PI) s.face -= TAU; else if (s.face < -Math.PI) s.face += TAU;
        }

        s.px = s.x; s.py = s.y;
        s.x += s.vx * dt; s.y += s.vy * dt;
        collideBoards(s, SR, 0.25);
        for (const sg of NET.skater) collideSeg(s, SR, sg, 2, 0.1);
    }

    function integrateGoalie(g, dt) {
        g.x = g.baseX;
        if (g.react > 0) { g.react -= dt; g.vy = 0; return; }
        const P = g.team === 1 ? DIFF[settings.diff] : DIFF.normal;
        const dy = g.targetY - g.y;
        const step = clamp(dy, -P.gspeed * dt, P.gspeed * dt);
        g.y += step; g.vy = step / dt;
    }

    function goalieThink(g, dt) {
        g.think -= dt;
        if (g.think > 0) return;
        g.think = 0.05;
        const P = g.team === 1 ? DIFF[settings.diff] : DIFF.normal;
        const out = g.team === 0 ? 1 : -1;
        const lineX = g.team === 0 ? GL : W - GL;
        const dx = (puck.x - lineX) * out;            // how far in front of the goal line the puck is
        const speed = Math.hypot(puck.vx, puck.vy);
        let ty;
        if (dx > 0 && puck.vx * out < -170 && speed > 350) {
            // a shot is coming: aim for where it will cross the goal line
            const t = dx / -(puck.vx * out);
            ty = puck.y + puck.vy * t;
            if (g.seenShot !== puck.shotId) {
                g.seenShot = puck.shotId;
                g.react = P.greact;
                g.noise = rnd(-P.gnoise, P.gnoise);
            }
            ty += g.noise;
        } else {
            // otherwise cut the angle: stand on the line from the puck to the net's centre
            ty = CY + (puck.y - CY) * clamp(60 / Math.max(70, dx), 0.12, 0.6);
        }
        g.targetY = clamp(ty, CY - GOALIE_RANGE, CY + GOALIE_RANGE);
    }

    /* ----------------------------------------------------------------------
       CPU skaters
       ---------------------------------------------------------------------- */

    function aiSkater(s, dt) {
        const P = s.team === 1 ? DIFF[settings.diff] : DIFF.normal;
        const mate = skaters[s.team][1 - s.idx];
        const foes = skaters[1 - s.team];
        const foeGoalie = goalies[1 - s.team];
        const dirX = dirOf(s.team), atkX = attackX(s.team), homeX = ownX(s.team);
        const ai = s.ai, c = puck.carrier;
        ai.pass -= dt; ai.chk -= dt;
        s.speedMul = P.speed;
        s.wantFace = null;
        s.charging = false; s.charge = 0;
        if (s.stun > 0) { s.mx = s.my = 0; return; }

        let tx = s.x, ty = s.y, throttle = 1;
        let avoidFoes = false;

        if (c === s) {
            ai.hold += dt;
            avoidFoes = true;
            const gd = Math.hypot(atkX - s.x, CY - s.y);
            if (ai.windup > 0) {
                // winding up: slow down, turn to the target, fire when the timer runs out
                ai.windup -= dt;
                s.wantFace = ai.aimAng;
                tx = s.x + Math.cos(ai.aimAng) * 40; ty = s.y + Math.sin(ai.aimAng) * 40; throttle = 0.4;
                if (ai.windup <= 0) {
                    shoot(s, ai.power, ai.aimAng + rnd(-P.aimErr, P.aimErr));
                    ai.hold = 0; ai.rj = rnd(0.7, 1);
                    ai.aimDepth = rnd(0.2, 1) * (Math.random() < 0.25 ? -1 : 1);
                }
            } else {
                // mostly go for the side the goalie isn't on, but not always to the very post
                const gOff = foeGoalie.y - CY;
                const side = Math.abs(gOff) > 6 ? (gOff > 0 ? -1 : 1) : (s.y < CY ? 1 : -1);
                const aimY = CY + side * ai.aimDepth * (GH - 16);
                const aimAng = Math.atan2(aimY - s.y, atkX - s.x);
                const front = (atkX - s.x) * dirX > 60;
                const blocked = foes.some((f) => distToSeg(f.x, f.y, s.x, s.y, atkX, aimY) < 26);
                const pressured = foes.some((f) => f.stun <= 0 && dist(f, s) < 70);
                const mateOpen = mate.stun <= 0 && !foes.some((f) => dist(f, mate) < 60);
                const mateAhead = (mate.x - s.x) * dirX > 60;

                if (front && gd < P.range * ai.rj && !blocked) {
                    ai.windup = P.react * rnd(0.7, 1.2); ai.aimAng = aimAng;
                    ai.power = clamp(0.45 + gd / 700, 0.5, 1);
                } else if (pressured && mateOpen && mateAhead && ai.pass <= 0) {
                    pass(s, true); ai.pass = 1.1; ai.hold = 0;
                    return;
                } else if (ai.hold > 3.6 && front) {
                    ai.windup = 0.08; ai.aimAng = aimAng; ai.power = 0.85;
                } else {
                    tx = atkX - dirX * 170;
                    ty = CY + (s.y >= CY ? 80 : -80);
                }
            }
        } else if (c && c.team === s.team) {
            // a teammate has the puck: get open
            ai.hold = 0; ai.windup = 0;
            if ((c.x - W / 2) * dirX > -60) { tx = atkX - dirX * 200; ty = CY + (c.y >= CY ? -85 : 85); }
            else { tx = clamp(c.x + dirX * 170, 90, W - 90); ty = clamp(CY + (CY - c.y) * 0.7, 80, H - 80); }
        } else if (c) {
            // the other team has it: the nearer skater harasses, the other covers the net
            ai.hold = 0; ai.windup = 0;
            const nearest = dist(s, c) <= dist(mate, c) + (mate.human ? 30 : 0);
            if (nearest) {
                tx = c.x + c.vx * 0.18; ty = c.y + c.vy * 0.18;
                if (Math.hypot(tx - s.x, ty - s.y) < 72) {
                    s.wantFace = Math.atan2(c.y - s.y, c.x - s.x);
                    if (ai.chk <= 0 && s.cdCheck <= 0) {
                        ai.chk = 0.9;
                        if (Math.random() < P.check) doCheck(s);
                    }
                }
            } else {
                tx = lerp(homeX + dirX * 90, c.x, 0.4); ty = lerp(CY, c.y, 0.55);
            }
        } else {
            // loose puck
            ai.hold = 0; ai.windup = 0;
            const dMe = dist(s, puck) + s.idx * 0.01, dMate = dist(mate, puck) + (mate.human ? 30 : 0);
            if (dMe <= dMate) { tx = puck.x + puck.vx * 0.2; ty = puck.y + puck.vy * 0.2; }
            else { tx = lerp(puck.x, atkX, 0.25); ty = clamp(lerp(puck.y, CY, 0.5) + (s.y < puck.y ? -60 : 60), 70, H - 70); }
        }

        // steer: head for the target, slow down on arrival, keep out of people's way
        let dx = tx - s.x, dy = ty - s.y;
        const d = Math.hypot(dx, dy);
        let mx = 0, my = 0;
        if (d > 6) { const th = clamp(d / 55, 0, 1) * throttle; mx = (dx / d) * th; my = (dy / d) * th; }
        const sep = (b, rad, w) => {
            const ex = s.x - b.x, ey = s.y - b.y, ed = Math.hypot(ex, ey);
            if (ed < rad && ed > 0.01) { const f = (1 - ed / rad) * w; mx += (ex / ed) * f; my += (ey / ed) * f; }
        };
        sep(mate, 48, 1.0);
        if (avoidFoes) for (const f of foes) sep(f, 90, 1.3);
        const m = Math.hypot(mx, my);
        if (m > 1) { mx /= m; my /= m; }
        s.mx = mx; s.my = my;
    }

    /* ----------------------------------------------------------------------
       Human control
       ---------------------------------------------------------------------- */

    function autoSelect(dt) {
        G.switchLock -= dt;
        const mine = skaters[0], cur = mine[G.hi], oth = mine[1 - G.hi];
        if (puck.carrier === oth) { G.hi = oth.idx; G.switchLock = 0.2; return; }   // control follows the puck
        if (puck.carrier === cur || G.switchLock > 0) return;
        if (dist(oth, puck) + 45 < dist(cur, puck)) { G.hi = oth.idx; G.switchLock = 0.5; }
    }

    function humanControl(s, dt) {
        const v = moveVec();
        s.mx = v.x; s.my = v.y; s.wantFace = null; s.speedMul = 1;
        const carrying = puck.carrier === s && s.stun <= 0;

        if (inp.shootDown && carrying) { s.charging = true; s.charge = 0; }
        if (s.charging) {
            if (!carrying) { s.charging = false; s.charge = 0; }
            else s.charge = Math.min(1, s.charge + dt / 0.65);
        }
        if (inp.shootUp && s.charging) shoot(s, s.charge, assistAim(s));
        if (inp.shootUp) { s.charging = false; s.charge = 0; }

        if (inp.passDown && carrying) {
            if (pass(s, false)) { G.hi = 1 - G.hi; G.switchLock = 0.6; }
        }
        if (inp.checkDown) doCheck(s);
        if (inp.switchDown) { G.hi = 1 - G.hi; G.switchLock = 0.8; sfx.pickup(); }
    }

    /* ----------------------------------------------------------------------
       Game flow
       ---------------------------------------------------------------------- */

    function resetFaceoff() {
        const spots = [[[455, CY], [330, CY + 80]], [[545, CY], [670, CY - 80]]];
        for (let t = 0; t < 2; t++) {
            for (let i = 0; i < 2; i++) {
                const s = skaters[t][i];
                s.x = s.px = spots[t][i][0]; s.y = s.py = spots[t][i][1];
                s.vx = s.vy = s.mx = s.my = 0;
                s.face = t === 0 ? 0 : Math.PI;
                s.stun = s.dash = s.charge = 0; s.charging = false; s.wantFace = null; s.human = false;
                s.cdPickup = s.cdCheck = s.shield = 0;
                s.ai = freshAI(); s.aiDt = 0;
                s.sq = 0; s.gt = 0;
            }
            const g = goalies[t];
            g.x = g.baseX; g.y = g.targetY = CY; g.vy = 0; g.react = 0; g.think = 0; g.hit = 0;
        }
        Object.assign(puck, { x: W / 2, y: CY, px: W / 2, py: CY, vx: 0, vy: 0, carrier: null, freeT: 0, still: 0, flare: 0 });
        G.hi = 0; G.switchLock = 0;
        // everything teleported: don't let the renderer blend from the old positions
        for (const e of bodies) { e.ox = e.rx = e.x; e.oy = e.ry = e.y; }
        for (const s of allSkaters) { s.of = s.rf = s.face; s.tx = s.x; s.ty = s.y; }
        puck.ox = puck.rx = puck.x; puck.oy = puck.ry = puck.y;
        clearTrails();
    }

    function beginCountdown(secs) {
        G.state = 'countdown'; G.cd = secs; G.cdShown = -1;
    }

    function tickCountdown(dt) {
        G.cd -= dt;
        const n = Math.ceil(G.cd);
        if (G.cd > 0 && n !== G.cdShown) {
            G.cdShown = n;
            if (!G.demo) { msg(String(n), 'neutral', n === 3 ? 'Get ready' : '', 1.1); sfx.beep(false); }
        }
        if (G.cd <= 0) {
            G.state = 'play';
            if (!G.demo) { msg('GO!', 'neutral', G.ot ? 'Next goal wins' : '', 0.8); sfx.beep(true); sfx.whistle(); }
        }
    }

    function scoreGoal(team) {
        G.score[team]++;
        G.state = 'goal';
        G.timer = G.demo ? 1.4 : 2.2;
        G.flash[1 - team] = 1.8;
        puck.carrier = null;
        for (const s of allSkaters) { s.charging = false; s.charge = 0; s.mx = s.my = 0; s.wantFace = null; }

        // the big moment: confetti, shockwaves up the LED floor, the whole board lights up
        const nx = team === 0 ? W - 22 : 22, tc = TEAM_C[team], tl = TEAM_CL[team];
        spawn(nx, CY, 80, { min: 90, max: 480, life: 1.9, size: 4.6, color: CONFETTI, drag: 0.45, grav: 150, kind: 1 });
        spawn(nx, CY, 56, { min: 60, max: 560, life: 1.1, size: 4.2, color: [tl, C_WHITE, tc], drag: 0.22 });
        ring(nx, CY, C_WHITE, 8, 380, 0.65, 3);
        ring(nx, CY, tl, 10, 560, 0.95, 5);
        ring(nx, CY, tc, 10, 760, 1.3, 9);
        ledPoke(nx, CY, 120, 1.4, tl);
        G.boardFlash = 1; G.boardCol = tc; G.orbit = 1;
        G.fx = G.demo ? 0.3 : 1; G.fxCol = tc;
        if (!G.demo) { kick(1); punch(0.07); hitStop(0.15); slowMo(0.2); }
        updateHud();
        if (!G.demo) {
            sfx.horn(); buzz(120);
            msg(team === 0 ? 'GOAL!' : 'THEY SCORE', team === 0 ? 'home' : 'away', `${TEAMS[0].name} ${G.score[0]} \u2013 ${G.score[1]} ${TEAMS[1].name}`, 2.4);
        }
    }

    // The nets are sealed boxes, so a puck that is inside one has gone in through the mouth.
    function checkGoal() {
        const p = puck;
        if (Math.abs(p.y - CY) >= GH) return;
        if (p.x < GL) scoreGoal(1);
        else if (p.x > W - GL) scoreGoal(0);
    }

    function tickGoal(dt) {
        physics(dt);
        G.timer -= dt;
        if (G.timer > 0) return;
        if (G.demo) { resetFaceoff(); G.state = 'play'; return; }
        if (G.ot) { finishGame(); return; }
        resetFaceoff();
        beginCountdown(2);
    }

    function periodEnd() {
        if (G.score[0] === G.score[1]) {
            G.ot = true;
            resetFaceoff();
            beginCountdown(2);
            msg('OVERTIME', 'neutral', 'Next goal wins', 1.8);
            sfx.buzzer();
        } else {
            finishGame();
        }
    }

    function finishGame() {
        G.state = 'over';
        G.endT = 1.6;
        sfx.buzzer(); buzz(200);
        const won = G.score[0] > G.score[1];
        msg('FINAL', won ? 'home' : 'away', `${TEAMS[0].name} ${G.score[0]} \u2013 ${G.score[1]} ${TEAMS[1].name}`, 1.6);
    }

    function tickPlay(dt) {
        if (!G.demo) {
            autoSelect(dt);
            for (const s of skaters[0]) s.human = s.idx === G.hi;
            humanControl(skaters[0][G.hi], dt);
        }
        // CPU skaters think 60 times a second, staggered (plenty for a reaction, half the work)
        const par = G.tk & 1;
        for (const s of allSkaters) {
            if (s.human && !G.demo) continue;
            s.aiDt += dt;
            if ((s.idx & 1) === par) { aiSkater(s, s.aiDt); s.aiDt = 0; }
        }
        for (const g of goalies) goalieThink(g, dt);
        physics(dt);

        // dead puck for 5s (pinned somewhere nobody can dig it out)? drop it again
        if (G.state === 'play') {
            puck.still = !puck.carrier && Math.hypot(puck.vx, puck.vy) < 8 ? puck.still + dt : 0;
            if (puck.still > 5) {
                resetFaceoff();
                if (G.demo) G.state = 'play';
                else { beginCountdown(2); msg('FACE-OFF', 'neutral', 'Puck was stuck', 1.2); sfx.whistle(); }
                return;
            }
        }

        if (!G.demo && G.state === 'play' && !G.ot) {
            G.time -= dt;
            if (G.time <= 0) { G.time = 0; updateHud(); periodEnd(); }
        }
    }

    function physics(dt) {
        const n = Math.max(1, Math.ceil(dt / 0.009)), h = dt / n;   // one slice per step at 120 Hz
        for (let i = 0; i < n; i++) {
            for (const s of allSkaters) integrateSkater(s, h);
            for (const g of goalies) integrateGoalie(g, h);
            for (let a = 0; a < bodies.length; a++) {
                for (let b = a + 1; b < bodies.length; b++) pairCollide(bodies[a], bodies[b]);
            }
            updatePuck(h);
            if (G.state === 'play') checkGoal();
            puck.px = puck.x; puck.py = puck.y;
        }
    }

    // One simulation step. Called exactly 120 times per second of game time.
    function tick(dt) {
        G.tk++;
        switch (G.state) {
            case 'countdown':
                for (const s of allSkaters) s.human = !G.demo && s.team === 0 && s.idx === G.hi;
                tickCountdown(dt);
                break;
            case 'play': tickPlay(dt); break;
            case 'goal': tickGoal(dt); break;
            case 'over':
                G.endT -= dt;
                if (G.endT <= 0 && G.screen === 'game') showEnd();
                break;
            default: break;
        }
        // input events are consumed by the step that handled them (a frame may run no steps at all)
        inp.shootDown = inp.shootUp = inp.passDown = inp.checkDown = inp.switchDown = false;
    }

    /* ----------------------------------------------------------------------
       HUD, menus and screens
       ---------------------------------------------------------------------- */

    const el = {
        home: $('#hk-score-home'), away: $('#hk-score-away'), clock: $('#hk-clock'),
        mute: $('#hk-mute'), pause: $('#hk-pause'),
        menu: $('#hk-menu'), paused: $('#hk-paused'), end: $('#hk-end'),
        play: $('#hk-play'), resume: $('#hk-resume'), record: $('#hk-record'),
    };

    function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

    // a score that changes pops (CSS animation restarted by toggling the class)
    function bump(node, text) {
        if (node.textContent === text) return;
        node.textContent = text;
        node.classList.remove('is-pop'); void node.offsetWidth; node.classList.add('is-pop');
    }

    function updateHud() {
        bump(el.home, String(G.score[0]));
        bump(el.away, String(G.score[1]));
    }

    let clockKey = '';
    function updateHudClock() {
        const low = !G.ot && !G.demo && G.time <= 10 && G.time > 0;
        const key = (G.ot ? 'OT' : String(Math.ceil(G.time))) + (low ? 'L' : '');
        if (key === clockKey) return;        // nothing visible changed: don't touch the DOM
        clockKey = key;
        let text;
        if (G.ot) text = 'OT';
        else {
            const s = Math.ceil(G.time);
            text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        }
        setText(el.clock, text);
        el.clock.classList.toggle('is-low', low);
        el.clock.classList.toggle('is-ot', G.ot);
    }

    function clearInput() {
        inp.shootDown = inp.shootUp = inp.passDown = inp.checkDown = inp.switchDown = false;
    }

    const inGame = () => G.screen === 'game' && !G.paused && G.state !== 'over';

    function openOverlay(node) {
        for (const o of [el.menu, el.paused, el.end]) o.classList.toggle('is-open', o === node);
    }

    function setScreen(name) {
        G.screen = name;
        document.body.dataset.screen = name;
    }

    function startGame() {
        initAudio();
        G.demo = false; G.paused = false; G.ot = false;
        G.score = [0, 0]; G.time = settings.len;
        G.stats = { sog: [0, 0], hits: [0, 0] };
        clearFx();
        resetFaceoff();
        updateHud(); updateHudClock();
        setScreen('game');
        openOverlay(null);
        clearMsg();
        beginCountdown(3);
    }

    function toMenu() {
        G.demo = true; G.paused = false; G.ot = false;
        G.score = [0, 0]; G.time = settings.len;
        clearFx();
        resetFaceoff();
        G.state = 'play';
        updateHud(); updateHudClock();
        setScreen('menu');
        clearMsg();
        refreshMenu();
        openOverlay(el.menu);
        el.play.focus({ preventScroll: true });
    }

    function pauseGame() {
        if (!inGame()) return;
        G.paused = true;
        keys.clear(); shootRelease(); clearInput();
        openOverlay(el.paused);
        el.resume.focus({ preventScroll: true });
    }

    function resumeGame() {
        if (!G.paused) return;
        G.paused = false;
        clearInput();
        openOverlay(null);
    }

    function togglePause() {
        if (G.screen !== 'game' || G.state === 'over') return;
        if (G.paused) resumeGame(); else pauseGame();
    }

    function setMuted(m) {
        audio.muted = m;
        store('ahg-hockey-muted', m);
        el.mute.setAttribute('aria-pressed', String(m));
        el.mute.setAttribute('aria-label', m ? 'Unmute sound' : 'Mute sound');
    }

    function record() { return Object.assign({ easy: [0, 0], normal: [0, 0], hard: [0, 0] }, store('ahg-hockey-record') || {}); }

    function refreshMenu() {
        for (const seg of document.querySelectorAll('.hk-seg')) {
            const cur = String(settings[seg.dataset.opt]);
            for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === cur));
        }
        const [w, l] = record()[settings.diff];
        el.record.textContent = w + l ? `Your record vs ${DIFF[settings.diff].label}: ${w} W \u2013 ${l} L` : '';
    }

    function showEnd() {
        const won = G.score[0] > G.score[1];
        const rec = record();
        rec[settings.diff][won ? 0 : 1]++;
        store('ahg-hockey-record', rec);

        setScreen('end');
        clearMsg();
        $('#hk-end-title').textContent = won ? 'You win!' : 'CPU wins';
        $('#hk-end-title').style.color = won ? TEAMS[0].light : TEAMS[1].light;
        $('#hk-end-score').textContent = `${G.score[0]} \u2013 ${G.score[1]}${G.ot ? ' (OT)' : ''}`;
        const row = (a, label, b) => `<tr><td class="is-home">${a}</td><td>${label}</td><td class="is-away">${b}</td></tr>`;
        $('#hk-end-stats').innerHTML =
            row(G.stats.sog[0], 'Shots on goal', G.stats.sog[1]) +
            row(G.stats.hits[0], 'Body checks', G.stats.hits[1]);
        openOverlay(el.end);
        $('#hk-rematch').focus({ preventScroll: true });
    }

    function bindUI() {
        for (const seg of document.querySelectorAll('.hk-seg')) {
            seg.addEventListener('click', (e) => {
                const b = e.target.closest('button');
                if (!b) return;
                const k = seg.dataset.opt;
                settings[k] = k === 'len' ? Number(b.dataset.v) : b.dataset.v;
                store('ahg-hockey-settings', settings);
                refreshMenu();
            });
        }
        el.play.addEventListener('click', startGame);
        $('#hk-rematch').addEventListener('click', startGame);
        $('#hk-restart').addEventListener('click', startGame);
        $('#hk-menu-btn').addEventListener('click', toMenu);
        $('#hk-quit').addEventListener('click', toMenu);
        el.resume.addEventListener('click', resumeGame);
        el.pause.addEventListener('click', togglePause);
        el.mute.addEventListener('click', () => { initAudio(); setMuted(!audio.muted); });

        bindStick();
        bindAction($('#hk-b-shoot'), shootPress, shootRelease);
        bindAction($('#hk-b-pass'), () => { inp.passDown = true; });
        bindAction($('#hk-b-check'), () => { inp.checkDown = true; });
        bindAction($('#hk-b-switch'), () => { inp.switchDown = true; });

        // show the on-screen controls on touch devices (and the moment a touch is seen)
        const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
        if (coarse) document.body.classList.add('hk-touch');
        window.addEventListener('touchstart', () => document.body.classList.add('hk-touch'), { once: true, passive: true });
    }

    /* ----------------------------------------------------------------------
       Rendering — "LED arena". Everything static is baked once per resize and
       every moving thing is a pre-rendered sprite, so a frame is mostly blits.
       ---------------------------------------------------------------------- */

    function rr(c, x, y, w, h, r) {
        c.beginPath();
        c.moveTo(x + r, y);
        c.arcTo(x + w, y, x + w, y + h, r);
        c.arcTo(x + w, y + h, x, y + h, r);
        c.arcTo(x, y + h, x, y, r);
        c.arcTo(x, y, x + w, y, r);
        c.closePath();
    }

    function seeded(seed) {
        return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    }

    /* --- sprites --------------------------------------------------------------------------- */

    const spr = { glow: [], bloom: [], sk: [[], []], gk: [], puck: null };
    const SK_BOX = 64, GK_BOX = 72, PK_BOX = 24;

    // Round light sprites, one per palette colour: "glow" has a white-hot core, "bloom" is a soft halo.
    function mkGlow(rgb, hot) {
        const S = 96, cv = document.createElement('canvas');
        cv.width = cv.height = S;
        const c = cv.getContext('2d');
        const g = c.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
        if (hot) {
            g.addColorStop(0, 'rgba(255,255,255,1)');
            g.addColorStop(0.1, `rgba(${rgb},1)`);
            g.addColorStop(0.38, `rgba(${rgb},0.34)`);
            g.addColorStop(0.7, `rgba(${rgb},0.07)`);
        } else {
            g.addColorStop(0, `rgba(${rgb},0.62)`);
            g.addColorStop(0.45, `rgba(${rgb},0.2)`);
            g.addColorStop(0.75, `rgba(${rgb},0.05)`);
        }
        g.addColorStop(1, `rgba(${rgb},0)`);
        c.fillStyle = g; c.fillRect(0, 0, S, S);
        return cv;
    }

    // A square sprite canvas covering `wu` world units, origin in the middle, drawn in world units.
    function mkSprite(wu, k) {
        const px = Math.max(8, Math.ceil(wu * k));
        const cv = document.createElement('canvas');
        cv.width = cv.height = px;
        const c = cv.getContext('2d');
        c.translate(px / 2, px / 2); c.scale(px / wu, px / wu);
        return { cv, c };
    }

    // Skater, facing +x: neon stick, glossy orb, bright visor arc across the front.
    function skaterArt(c, team, stunned) {
        const T = TEAMS[team];
        const main = stunned ? '#6b7186' : T.main, dark = stunned ? '#2a2e3e' : T.dark, rim = stunned ? '#c9cede' : T.light;
        c.lineCap = 'round'; c.lineJoin = 'round';
        c.strokeStyle = 'rgba(0,0,0,0.55)'; c.lineWidth = 6;
        c.beginPath(); c.moveTo(3, 10); c.lineTo(STICK - 3, 3.5); c.lineTo(STICK + 2, -3.5); c.stroke();
        c.strokeStyle = rim; c.lineWidth = 3;
        c.beginPath(); c.moveTo(3, 10); c.lineTo(STICK - 3, 3.5); c.stroke();
        c.strokeStyle = '#ffffff'; c.lineWidth = 3.4;
        c.beginPath(); c.moveTo(STICK - 3, 3.5); c.lineTo(STICK + 2, -3.5); c.stroke();

        const g = c.createRadialGradient(-4.5, -5, 1, 0, 0, SR + 1);
        g.addColorStop(0, rim); g.addColorStop(0.5, main); g.addColorStop(1, dark);
        c.fillStyle = g; c.beginPath(); c.arc(0, 0, SR, 0, TAU); c.fill();
        c.strokeStyle = rim; c.lineWidth = 2.2;
        c.beginPath(); c.arc(0, 0, SR - 0.6, 0, TAU); c.stroke();
        c.strokeStyle = '#ffffff'; c.lineWidth = 3.4;
        c.beginPath(); c.arc(0, 0, SR - 5.2, -0.85, 0.85); c.stroke();
        c.fillStyle = 'rgba(255,255,255,0.4)';
        c.beginPath(); c.arc(-6.5, 0, 2, 0, TAU); c.fill();
    }

    // Goalie, facing +x (out into the rink); the away goalie is drawn turned round.
    function goalieArt(c, team) {
        const T = TEAMS[team];
        c.lineCap = 'round';
        c.fillStyle = 'rgba(232,242,255,0.96)'; c.strokeStyle = T.light; c.lineWidth = 2;
        c.beginPath(); c.ellipse(2, 0, 9, 22, 0, 0, TAU); c.fill(); c.stroke();
        c.strokeStyle = 'rgba(90,110,160,0.55)'; c.lineWidth = 1.2;
        c.beginPath();
        for (const y of [-12, -4, 4, 12]) { c.moveTo(-4, y); c.lineTo(8, y); }
        c.stroke();
        const g = c.createRadialGradient(-4, -4, 1, -1, 0, 15);
        g.addColorStop(0, T.light); g.addColorStop(0.55, T.main); g.addColorStop(1, T.dark);
        c.fillStyle = g; c.strokeStyle = T.light; c.lineWidth = 1.6;
        c.beginPath(); c.ellipse(-1, 0, 8, 14, 0, 0, TAU); c.fill(); c.stroke();
        c.fillStyle = T.dark; c.strokeStyle = T.light; c.lineWidth = 1.2;
        c.beginPath(); c.arc(7, -16, 5, 0, TAU); c.fill(); c.stroke();
        c.beginPath(); c.arc(7, 16, 5.5, 0, TAU); c.fill(); c.stroke();
        c.fillStyle = '#ffffff'; c.strokeStyle = T.light; c.lineWidth = 1.4;
        c.beginPath(); c.arc(0, 0, 6.4, 0, TAU); c.fill(); c.stroke();
        c.strokeStyle = T.dark; c.lineWidth = 2;
        c.beginPath(); c.moveTo(2.5, -3.6); c.lineTo(2.5, 3.6); c.stroke();
    }

    function puckArt(c) {
        c.fillStyle = '#05060c'; c.beginPath(); c.arc(0, 0, PR, 0, TAU); c.fill();
        c.strokeStyle = '#ffffff'; c.lineWidth = 1.8; c.beginPath(); c.arc(0, 0, PR - 0.9, 0, TAU); c.stroke();
        c.strokeStyle = 'rgba(255,255,255,0.45)'; c.lineWidth = 1; c.beginPath(); c.arc(0, 0, PR - 3.2, 0, TAU); c.stroke();
        c.fillStyle = '#ffffff'; c.beginPath(); c.arc(PR - 3.4, 0, 1.2, 0, TAU); c.fill();   // marker, so you can see it spin
    }

    function buildSprites() {
        if (!spr.glow.length) {
            for (let i = 0; i < RGB.length; i++) { spr.glow.push(mkGlow(RGB[i], true)); spr.bloom.push(mkGlow(RGB[i], false)); }
        }
        const k = Math.min(4, view.s * view.dpr * 2);   // drawn at twice the screen size, so rotating them stays crisp
        for (let t = 0; t < 2; t++) {
            for (let st = 0; st < 2; st++) { const o = mkSprite(SK_BOX, k); skaterArt(o.c, t, st === 0); spr.sk[t][st] = o.cv; }   // [0] stunned, [1] normal
            const g = mkSprite(GK_BOX, k); goalieArt(g.c, t); spr.gk[t] = g.cv;
        }
        const p = mkSprite(PK_BOX, k); puckArt(p.c); spr.puck = p.cv;
    }

    /* --- the baked rink --------------------------------------------------------------------- */

    // A line drawn like a neon tube: wide soft glow, tighter glow, bright core, white-hot centre.
    function neon(c, rgb, w, a, path) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        c.lineCap = 'round'; c.lineJoin = 'round';
        c.strokeStyle = `rgba(${rgb},${0.16 * a})`; c.lineWidth = w * 4.6; path(); c.stroke();
        c.strokeStyle = `rgba(${rgb},${0.34 * a})`; c.lineWidth = w * 2.2; path(); c.stroke();
        c.strokeStyle = `rgba(${rgb},${0.95 * a})`; c.lineWidth = w; path(); c.stroke();
        c.strokeStyle = `rgba(255,255,255,${0.75 * a})`; c.lineWidth = w * 0.38; path(); c.stroke();
        c.restore();
    }

    function buildRink() {
        const k = view.s * view.dpr;
        rinkCv.width = Math.max(1, Math.ceil((W + 2 * MARGIN) * k));
        rinkCv.height = Math.max(1, Math.ceil((H + 2 * MARGIN) * k));
        const c = rinkCv.getContext('2d');
        c.setTransform(k, 0, 0, k, MARGIN * k, MARGIN * k);
        c.clearRect(-MARGIN, -MARGIN, W + 2 * MARGIN, H + 2 * MARGIN);
        const BL = '79,134,255', RD = '255,63,108', YL = '255,210,63';

        // the arena glows behind the boards
        c.save();
        c.shadowColor = 'rgba(120,96,255,0.6)'; c.shadowBlur = 22 * k;
        c.fillStyle = '#060818';
        rr(c, -4, -4, W + 8, H + 8, CORNER + 4); c.fill();
        c.restore();

        // dark glass floor
        const ice = c.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, 620);
        ice.addColorStop(0, '#1b2658'); ice.addColorStop(0.5, '#0e1536'); ice.addColorStop(1, '#070a1d');
        c.fillStyle = ice;
        rr(c, 0, 0, W, H, CORNER); c.fill();

        c.save();
        rr(c, 0, 0, W, H, CORNER); c.clip();

        // each team's half is tinted with its colour
        const zone = c.createLinearGradient(0, 0, W, 0);
        zone.addColorStop(0, `rgba(${BL},0.22)`); zone.addColorStop(0.38, `rgba(${BL},0)`);
        zone.addColorStop(0.62, `rgba(${RD},0)`); zone.addColorStop(1, `rgba(${RD},0.22)`);
        c.fillStyle = zone; c.fillRect(0, 0, W, H);

        // the LED dot matrix under the glass (the reactive dots are drawn on top every frame)
        c.fillStyle = 'rgba(165,190,255,0.2)';
        c.beginPath();
        for (let j = 0; j < LR; j++) for (let i = 0; i < LC; i++) { const x = (i + 0.5) * LP, y = (j + 0.5) * LP; c.moveTo(x + 1.2, y); c.arc(x, y, 1.2, 0, TAU); }
        c.fill();

        // faint old scratches and a diagonal sheen across the glass
        const rand = seeded(7);
        c.lineWidth = 1; c.strokeStyle = 'rgba(140,190,255,0.07)';
        for (let i = 0; i < 60; i++) {
            const x = rand() * W, y = rand() * H, a = rand() * TAU, l = 60 + rand() * 220;
            c.beginPath(); c.moveTo(x, y);
            c.quadraticCurveTo(x + Math.cos(a + 0.4) * l * 0.5, y + Math.sin(a + 0.4) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
            c.stroke();
        }
        const sheen = c.createLinearGradient(0, 0, W, H);
        sheen.addColorStop(0.3, 'rgba(255,255,255,0)'); sheen.addColorStop(0.42, 'rgba(255,255,255,0.05)'); sheen.addColorStop(0.5, 'rgba(255,255,255,0)');
        sheen.addColorStop(0.64, 'rgba(255,255,255,0.032)'); sheen.addColorStop(0.76, 'rgba(255,255,255,0)');
        c.fillStyle = sheen; c.fillRect(0, 0, W, H);

        // lines: yellow centre, each team's colour for its own blue line, goal line and circles
        const vline = (x) => () => { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); };
        const circle = (x, y, r) => () => { c.beginPath(); c.arc(x, y, r, 0, TAU); };
        neon(c, BL, 5, 0.95, vline(330)); neon(c, RD, 5, 0.95, vline(670));
        neon(c, BL, 2, 0.9, vline(GL)); neon(c, RD, 2, 0.9, vline(W - GL));
        neon(c, YL, 4, 1, vline(W / 2));
        neon(c, YL, 3, 0.95, circle(W / 2, CY, 70));
        neon(c, '255,255,255', 1.4, 0.4, circle(W / 2, CY, 38));
        for (const [fx, fy] of [[185, 150], [185, 350]]) { neon(c, BL, 2.4, 0.85, circle(fx, fy, 52)); neon(c, BL, 4, 1, circle(fx, fy, 1)); }
        for (const [fx, fy] of [[815, 150], [815, 350]]) { neon(c, RD, 2.4, 0.85, circle(fx, fy, 52)); neon(c, RD, 4, 1, circle(fx, fy, 1)); }

        // creases and nets, drawn for the left end then mirrored for the right
        for (const mirror of [false, true]) {
            const rgb = mirror ? RD : BL;
            c.save();
            if (mirror) { c.translate(W, 0); c.scale(-1, 1); }
            c.fillStyle = `rgba(${rgb},0.13)`;
            c.beginPath(); c.arc(GL, CY, 54, -Math.PI / 2, Math.PI / 2); c.closePath(); c.fill();
            neon(c, rgb, 2.2, 0.9, () => { c.beginPath(); c.arc(GL, CY, 54, -Math.PI / 2, Math.PI / 2); });

            c.fillStyle = 'rgba(3,5,14,0.82)'; c.fillRect(0, CY - GH, GL, 2 * GH);
            c.fillStyle = `rgba(${rgb},0.1)`; c.fillRect(0, CY - GH, GL, 2 * GH);
            c.strokeStyle = `rgba(${rgb},0.32)`; c.lineWidth = 1;
            c.beginPath();
            for (let x = 8; x < GL; x += 8) { c.moveTo(x, CY - GH); c.lineTo(x, CY + GH); }
            for (let y = CY - GH + 8; y < CY + GH; y += 8) { c.moveTo(0, y); c.lineTo(GL, y); }
            c.stroke();
            neon(c, rgb, 3.2, 1, () => { c.beginPath(); c.moveTo(0, CY - GH); c.lineTo(GL, CY - GH); c.lineTo(GL, CY + GH); c.lineTo(0, CY + GH); });
            for (const py of [CY - GH, CY + GH]) {
                c.fillStyle = `rgba(${rgb},0.55)`; c.beginPath(); c.arc(GL, py, 8, 0, TAU); c.fill();
                c.fillStyle = '#ffffff'; c.beginPath(); c.arc(GL, py, 3.6, 0, TAU); c.fill();
            }
            c.restore();
        }
        c.restore();

        // boards: a dark rail around a glowing LED tube that runs from blue (home) to red (away)
        c.lineWidth = 16; c.strokeStyle = '#080b1d';
        rr(c, -8, -8, W + 16, H + 16, CORNER + 8); c.stroke();
        c.lineWidth = 1.5; c.strokeStyle = 'rgba(130,150,255,0.35)';
        rr(c, -15, -15, W + 30, H + 30, CORNER + 15); c.stroke();
        const tube = c.createLinearGradient(0, 0, W, 0);
        tube.addColorStop(0, '#4f86ff'); tube.addColorStop(0.5, '#a97bff'); tube.addColorStop(1, '#ff3f6c');
        c.save();
        c.shadowColor = 'rgba(150,130,255,0.95)'; c.shadowBlur = 14 * k;
        c.strokeStyle = tube; c.lineWidth = 4;
        rr(c, -3, -3, W + 6, H + 6, CORNER + 3); c.stroke();
        c.restore();
        c.strokeStyle = 'rgba(255,255,255,0.85)'; c.lineWidth = 1.3;
        rr(c, -3, -3, W + 6, H + 6, CORNER + 3); c.stroke();
    }

    // Points along the board tube, for the three orbs that circle the rink (like the logo's orbits).
    const PER = (() => {
        const R = CORNER + 3, Lx = W + 6 - 2 * R, Ly = H + 6 - 2 * R, qa = Math.PI * R / 2;
        return { R, Lx, Ly, qa, total: 2 * Lx + 2 * Ly + 4 * qa };
    })();
    const pp = { x: 0, y: 0 };
    function perim(s) {
        const { R, Lx, Ly, qa, total } = PER;
        const L = -3, T = -3, Rt = W + 3, B = H + 3;
        s = ((s % total) + total) % total;
        if (s < Lx) { pp.x = L + R + s; pp.y = T; return; }
        s -= Lx;
        if (s < qa) { const a = -Math.PI / 2 + s / R; pp.x = Rt - R + Math.cos(a) * R; pp.y = T + R + Math.sin(a) * R; return; }
        s -= qa;
        if (s < Ly) { pp.x = Rt; pp.y = T + R + s; return; }
        s -= Ly;
        if (s < qa) { const a = s / R; pp.x = Rt - R + Math.cos(a) * R; pp.y = B - R + Math.sin(a) * R; return; }
        s -= qa;
        if (s < Lx) { pp.x = Rt - R - s; pp.y = B; return; }
        s -= Lx;
        if (s < qa) { const a = Math.PI / 2 + s / R; pp.x = L + R + Math.cos(a) * R; pp.y = B - R + Math.sin(a) * R; return; }
        s -= qa;
        if (s < Ly) { pp.x = L; pp.y = B - R - s; return; }
        s -= Ly;
        const a = Math.PI + s / R; pp.x = L + R + Math.cos(a) * R; pp.y = T + R + Math.sin(a) * R;
    }
    const ORBIT_COL = [C_AWAY, C_GREEN, C_HOME];
    let orbitPos = 0;

    /* --- per-frame state: snapshot / interpolate ------------------------------------------- */

    // Called before every simulation step: remember where everything was.
    function snapshot() {
        for (let i = 0; i < bodies.length; i++) { const e = bodies[i]; e.ox = e.x; e.oy = e.y; }
        for (let i = 0; i < allSkaters.length; i++) allSkaters[i].of = allSkaters[i].face;
        puck.ox = puck.x; puck.oy = puck.y;
        pushTail(puck.x, puck.y);
    }

    // Blend the last two simulation states by how far the frame is into the next step (0..1).
    function interp(a) {
        for (let i = 0; i < bodies.length; i++) { const e = bodies[i]; e.rx = e.ox + (e.x - e.ox) * a; e.ry = e.oy + (e.y - e.oy) * a; }
        for (let i = 0; i < allSkaters.length; i++) { const s = allSkaters[i]; s.rf = s.of + angDiff(s.of, s.face) * a; }
        puck.rx = puck.ox + (puck.x - puck.ox) * a; puck.ry = puck.oy + (puck.y - puck.oy) * a;
    }

    /* --- per-frame effects: runs once per frame, in real time scaled by slow-mo / hit-stop --- */

    const TR_WIDE = ['rgba(79,134,255,0.12)', 'rgba(255,63,108,0.12)'];
    const TR_CORE = ['rgba(160,196,255,0.36)', 'rgba(255,150,178,0.36)'];
    let ptx = W / 2, pty = CY, chargeAcc = 0;

    // Light painting: every mover leaves a glowing ribbon on the trail canvas, which slowly fades.
    function paintTrails(vdt) {
        const t = trailCx;
        t.globalCompositeOperation = 'lighter';
        t.lineCap = 'butt';
        for (let i = 0; i < allSkaters.length; i++) {
            const s = allSkaters[i];
            const dx = s.rx - s.tx, dy = s.ry - s.ty, d2 = dx * dx + dy * dy;
            if (d2 > 0.02 && d2 < 2500 && s.vx * s.vx + s.vy * s.vy > 4900) {
                t.strokeStyle = TR_WIDE[s.team]; t.lineWidth = 11;
                t.beginPath(); t.moveTo(s.tx, s.ty); t.lineTo(s.rx, s.ry); t.stroke();
                t.strokeStyle = TR_CORE[s.team]; t.lineWidth = 3.6;
                t.beginPath(); t.moveTo(s.tx, s.ty); t.lineTo(s.rx, s.ry); t.stroke();
            }
            s.tx = s.rx; s.ty = s.ry;
        }
        const pdx = puck.rx - ptx, pdy = puck.ry - pty, pd2 = pdx * pdx + pdy * pdy;
        if (!puck.carrier && pd2 > 0.02 && pd2 < 6400 && puck.vx * puck.vx + puck.vy * puck.vy > 62500) {
            t.strokeStyle = 'rgba(190,220,255,0.14)'; t.lineWidth = 8;
            t.beginPath(); t.moveTo(ptx, pty); t.lineTo(puck.rx, puck.ry); t.stroke();
            t.strokeStyle = 'rgba(255,255,255,0.5)'; t.lineWidth = 2.4;
            t.beginPath(); t.moveTo(ptx, pty); t.lineTo(puck.rx, puck.ry); t.stroke();
        }
        ptx = puck.rx; pty = puck.ry;

        G.fadeAcc += vdt;
        if (G.fadeAcc >= 0.05) {
            t.globalCompositeOperation = 'destination-out';
            t.fillStyle = `rgba(0,0,0,${1 - Math.exp(-G.fadeAcc * 1.5)})`;
            t.fillRect(0, 0, W, H);
            G.fadeAcc = 0;
        }
    }

    function visuals(fdt) {
        G.rt += fdt;
        if (G.freeze > 0) G.freeze -= fdt;                         // hit-stop is counted in real time
        G.ts += (G.tsT - G.ts) * (1 - Math.exp(-fdt * 1.8));       // slow-mo eases back to normal speed
        if (G.tsT - G.ts < 0.003) G.ts = G.tsT;
        const vdt = G.freeze > 0 ? 0 : fdt * G.ts;                 // "visual" time: stops in hit-stop, slows in slow-mo
        G.vt += vdt;

        if (G.msgT > 0) { G.msgT -= fdt; if (G.msgT <= 0) clearMsg(); }
        G.shake = Math.max(0, G.shake - fdt * 1.9);
        G.zoom *= Math.exp(-fdt * 7); if (G.zoom < 0.0005) G.zoom = 0;
        G.fx = Math.max(0, G.fx - fdt * 1.9);

        if (vdt > 0) {
            G.flash[0] = Math.max(0, G.flash[0] - vdt); G.flash[1] = Math.max(0, G.flash[1] - vdt);
            G.boardFlash = Math.max(0, G.boardFlash - vdt);
            G.orbit = Math.max(0, G.orbit - vdt * 0.55);
            puck.flare = Math.max(0, puck.flare - vdt * 5);
            const sq = Math.exp(-vdt * 9);
            for (let i = 0; i < allSkaters.length; i++) {
                const s = allSkaters[i];
                s.sq *= sq;
                if (s.dash > 0) { s.gt -= vdt; if (s.gt <= 0) { s.gt = 0.022; ghost(s); } }
            }
            for (let i = 0; i < goalies.length; i++) goalies[i].hit = Math.max(0, goalies[i].hit - vdt * 4);
            for (let i = 0; i < GN; i++) if (GS.life[i] > 0) GS.life[i] -= vdt;
            orbitPos += (120 + 900 * G.orbit) * vdt;

            updateParts(vdt);
            if (QL.led) updateLed(vdt);
            updateRings(vdt);
            paintTrails(vdt);

            // charging a shot: sparks gather at the skater
            const hs = skaters[0][G.hi];
            if (!G.demo && hs.charging && puck.carrier === hs && hs.charge > 0.1) {
                chargeAcc += vdt * (8 + 30 * hs.charge);
                while (chargeAcc >= 1) {
                    chargeAcc -= 1;
                    const a = rnd(0, TAU);
                    spawn(hs.rx + Math.cos(a) * 30, hs.ry + Math.sin(a) * 30, 1, { dir: a + Math.PI, spread: 0.05, min: 60, max: 90, life: 0.3, size: 2.4, color: hs.charge > 0.8 ? [C_WHITE, C_YELLOW] : C_YELLOW });
                }
            }
        }
        updateCamera(fdt);
        updateHudClock();
    }

    /* --- drawing ---------------------------------------------------------------------------- */

    // The world -> device matrix for this frame (view + zoom punch + shake), kept in plain numbers.
    let ba = 1, bb = 0, bc = 0, bd = 1, be = 0, bf = 0;
    const setBase = () => cx.setTransform(ba, bb, bc, bd, be, bf);

    // Position, rotate and stretch the context for drawing something at a world point.
    function place(x, y, rot, sx, sy) {
        const co = Math.cos(rot), si = Math.sin(rot);
        cx.setTransform((ba * co + bc * si) * sx, (bb * co + bd * si) * sx, (bc * co - ba * si) * sy, (bd * co - bb * si) * sy,
            ba * x + bc * y + be, bb * x + bd * y + bf);
    }

    const blob = (img, x, y, d) => cx.drawImage(img, x - d / 2, y - d / 2, d, d);   // un-rotated, under setBase()

    const NO_DASH = [], DASH_RING = [7, 6], DASH_AIM = [2, 9];
    const TAIL_STYLE = [[], [], []];   // [colour channel][level] -> stroke style, built once
    (() => {
        const chan = ['255,63,108', '109,255,92', '79,134,255'];
        for (let ch = 0; ch < 3; ch++) for (let lv = 0; lv < 6; lv++) TAIL_STYLE[ch].push(`rgba(${chan[ch]},${(0.12 + 0.13 * lv).toFixed(2)})`);
    })();
    const TAIL_WHITE = [];
    for (let lv = 0; lv < 6; lv++) TAIL_WHITE.push(`rgba(220,236,255,${(0.1 + 0.12 * lv).toFixed(2)})`);

    function drawSpeedTail() {
        const sp = Math.hypot(puck.vx, puck.vy);
        if (puck.carrier || sp < 380 || tbCount < 3) return;
        const n = tbCount, nx = -puck.vy / sp, ny = puck.vx / sp;
        const passes = QL.prism ? 3 : 1;
        cx.lineCap = 'round'; cx.lineJoin = 'round';
        cx.globalAlpha = Math.min(1, (sp - 380) / 300);
        for (let ch = 0; ch < passes; ch++) {
            const off = QL.prism ? (ch - 1) * 2.6 : 0;
            // older -> newer in 6 chunks; each chunk is one stroke with its own width and brightness
            const per = Math.max(1, Math.ceil(n / 6));
            for (let lv = 0, i0 = 0; i0 < n; lv++, i0 += per) {
                const i1 = Math.min(n - 1, i0 + per);
                cx.strokeStyle = QL.prism ? TAIL_STYLE[ch][lv] : TAIL_WHITE[lv];
                cx.lineWidth = (QL.prism ? 2.2 : 3) + lv * 0.9;
                cx.beginPath();
                for (let i = i0; i <= i1; i++) {
                    const idx = ((tbHead - n + i) % TN + TN) % TN;
                    const x = TB[idx * 2] + nx * off, y = TB[idx * 2 + 1] + ny * off;
                    if (i === i0) cx.moveTo(x, y); else cx.lineTo(x, y);
                }
                if (i1 === n - 1) cx.lineTo(puck.rx + nx * off, puck.ry + ny * off);
                cx.stroke();
            }
        }
        cx.globalAlpha = 1;
    }

    function drawSkaterBody(s) {
        const sp = Math.min(1.4, Math.hypot(s.vx, s.vy) / 285), dash = s.dash > 0 ? 1 : 0;
        const sx = 1 + 0.1 * sp + 0.28 * dash - 0.3 * s.sq, sy = 1 - 0.06 * sp - 0.14 * dash + 0.3 * s.sq;   // squash & stretch
        place(s.rx, s.ry, s.rf, sx, sy);
        cx.drawImage(spr.sk[s.team][s.stun > 0 ? 0 : 1], -SK_BOX / 2, -SK_BOX / 2, SK_BOX, SK_BOX);
    }

    function render() {
        const d = view.dpr, m = view.m;
        let a = m[0], b = m[1], c = m[2], dd = m[3], e = m[4], f = m[5];
        const Z = 1 + G.zoom;
        if (Z > 1.0005) {
            a *= Z; b *= Z; c *= Z; dd *= Z;
            e = (e - view.w / 2) * Z + view.w / 2; f = (f - view.h / 2) * Z + view.h / 2;
        }
        if (G.shake > 0.003 && !reduce.on) {
            const T = G.rt, amp = G.shake * G.shake * 7.5;
            e += (Math.sin(T * 47.3) + 0.6 * Math.sin(T * 91.1 + 1.7)) * amp;
            f += (Math.sin(T * 53.9 + 2.3) + 0.6 * Math.sin(T * 87.7 + 0.5)) * amp;
        }
        ba = a * d; bb = b * d; bc = c * d; bd = dd * d; be = e * d; bf = f * d;

        cx.setTransform(1, 0, 0, 1, 0, 0);
        cx.globalCompositeOperation = 'source-over'; cx.globalAlpha = 1;
        cx.clearRect(0, 0, canvas.width, canvas.height);
        setBase();
        cx.drawImage(rinkCv, -MARGIN, -MARGIN, W + 2 * MARGIN, H + 2 * MARGIN);

        /* additive layer 1: light on the floor */
        cx.globalCompositeOperation = 'lighter';
        cx.drawImage(trailCv, 0, 0, W, H);

        if (QL.led) {
            for (let j = 0; j < LR; j++) {
                for (let i = 0; i < LC; i++) {
                    const k = j * LC + i, v = led[k];
                    if (v < 0.06) continue;
                    cx.globalAlpha = v > 1 ? 1 : v;
                    blob(spr.glow[ledC[k]], (i + 0.5) * LP, (j + 0.5) * LP, 8 + 12 * (v > 1 ? 1 : v));
                }
            }
        }

        for (let i = 0; i < RG.n; i++) {
            const t = RG.life[i] / RG.max[i];
            cx.strokeStyle = COLS[RG.col[i]];
            cx.beginPath(); cx.arc(RG.x[i], RG.y[i], RG.r[i], 0, TAU);
            cx.globalAlpha = t * 0.25; cx.lineWidth = RG.w[i] * 3.2; cx.stroke();
            cx.globalAlpha = Math.min(1, t * 1.2); cx.lineWidth = RG.w[i] * (0.4 + 0.6 * t); cx.stroke();
        }

        // the net that just let one in flashes in the scorer's colour
        for (let t = 0; t < 2; t++) {
            if (G.flash[t] <= 0 || Math.floor(G.flash[t] * 6) % 2 !== 0) continue;
            cx.globalAlpha = 0.55; cx.fillStyle = COLS[TEAM_C[1 - t]];
            cx.fillRect(t === 0 ? 0 : W - GL, CY - GH, GL, 2 * GH);
            cx.globalAlpha = 0.9; blob(spr.bloom[C_WHITE], t === 0 ? GL / 2 : W - GL / 2, CY, 190);
        }

        // goal: the whole board tube flares in the scorer's colour
        if (G.boardFlash > 0.01) {
            cx.globalAlpha = Math.min(1, G.boardFlash * 1.1); cx.strokeStyle = COLS[G.boardCol];
            cx.lineWidth = 6 + 10 * G.boardFlash;
            rr(cx, -3, -3, W + 6, H + 6, CORNER + 3); cx.stroke();
            cx.lineWidth = 2.2; cx.strokeStyle = '#ffffff'; rr(cx, -3, -3, W + 6, H + 6, CORNER + 3); cx.stroke();
        }

        // three orbs chase round the boards, and three more orbit the centre-ice emblem
        const tail = QL.tail, boost = Math.min(1, 0.35 + G.orbit * 1.4);
        for (let o = 0; o < 3; o++) {
            const img = spr.glow[ORBIT_COL[o]], base = orbitPos + (o * PER.total) / 3;
            for (let i = tail; i >= 0; i--) {
                perim(base - i * 16);
                const fr = 1 - i / (tail + 1);
                cx.globalAlpha = fr * fr * boost + (i === 0 ? 0.3 : 0);
                blob(img, pp.x, pp.y, 12 + 22 * fr);
            }
        }
        for (let j = 0; j < 3; j++) {
            const an = G.vt * 1.1 + (j * TAU) / 3;
            cx.globalAlpha = 0.95;
            blob(spr.glow[ORBIT_COL[j]], W / 2 + Math.cos(an) * 38, CY + Math.sin(an) * 38, 22);
        }
        cx.globalAlpha = 0.55; blob(spr.bloom[C_WHITE], W / 2, CY, 46);

        /* additive layer 2: under-glow, dash afterimages, the puck's halo */
        for (let i = 0; i < GN; i++) {
            if (GS.life[i] <= 0) continue;
            cx.globalAlpha = (GS.life[i] / 0.22) * 0.42;
            place(GS.x[i], GS.y[i], GS.f[i], 1.18, 0.9);
            cx.drawImage(spr.sk[GS.team[i]][1], -SK_BOX / 2, -SK_BOX / 2, SK_BOX, SK_BOX);
        }
        setBase();
        const showYou = !G.demo && G.screen === 'game' && G.state !== 'over';
        for (let i = 0; i < allSkaters.length; i++) {
            const s = allSkaters[i], you = showYou && s.human;
            cx.globalAlpha = (you ? 0.95 : 0.6) + 0.2 * Math.min(1, Math.hypot(s.vx, s.vy) / 285);
            blob(spr.bloom[TEAM_C[s.team]], s.rx, s.ry, you ? 92 : 78);
        }
        for (let i = 0; i < goalies.length; i++) { cx.globalAlpha = 0.5 + 0.5 * goalies[i].hit; blob(spr.bloom[TEAM_C[i]], goalies[i].rx, goalies[i].ry, 84); }
        const psp = Math.hypot(puck.vx, puck.vy);
        cx.globalAlpha = 0.95;
        blob(spr.bloom[!puck.carrier && psp > 420 ? C_WHITE : TEAM_CL[puck.lastTeam]], puck.rx, puck.ry, 36 + 30 * puck.flare + Math.min(20, psp / 50));

        /* normal layer: the bodies */
        cx.globalCompositeOperation = 'source-over'; cx.globalAlpha = 1;
        for (let i = 0; i < goalies.length; i++) {
            const g = goalies[i];
            place(g.rx, g.ry, g.team === 1 ? Math.PI : 0, 1, 1);
            cx.drawImage(spr.gk[g.team], -GK_BOX / 2, -GK_BOX / 2, GK_BOX, GK_BOX);
        }
        for (let i = 0; i < allSkaters.length; i++) if (!(showYou && allSkaters[i].human)) drawSkaterBody(allSkaters[i]);
        for (let i = 0; i < allSkaters.length; i++) if (showYou && allSkaters[i].human) drawSkaterBody(allSkaters[i]);
        place(puck.rx, puck.ry, G.vt * 14, 1, 1);
        cx.drawImage(spr.puck, -PK_BOX / 2, -PK_BOX / 2, PK_BOX, PK_BOX);
        setBase();

        /* additive layer 3: everything that glows on top */
        cx.globalCompositeOperation = 'lighter';
        drawSpeedTail();

        for (let i = 0; i < goalies.length; i++) {          // each goalie's shield arc
            const g = goalies[i], face = g.team === 0 ? 0 : Math.PI;
            cx.strokeStyle = COLS[TEAM_CL[g.team]]; cx.lineCap = 'round';
            cx.beginPath(); cx.arc(g.rx, g.ry, 28, face - 0.95, face + 0.95);
            cx.globalAlpha = 0.18 + 0.4 * g.hit; cx.lineWidth = 9; cx.stroke();
            cx.globalAlpha = 0.45 + 0.55 * g.hit; cx.lineWidth = 2.6; cx.stroke();
        }

        for (let i = 0; i < allSkaters.length; i++) {       // stunned: little stars circling
            const s = allSkaters[i];
            if (s.stun <= 0) continue;
            cx.globalAlpha = 0.95;
            for (let n = 0; n < 3; n++) { const an = G.vt * 6 + (n * TAU) / 3; blob(spr.glow[C_YELLOW], s.rx + Math.cos(an) * 18, s.ry + Math.sin(an) * 18, 10); }
        }

        if (showYou) {
            const s = skaters[0][G.hi];
            // "this one is yours": a dashed green ring and a bobbing arrow that always points down the screen
            cx.strokeStyle = COLS[C_GREEN]; cx.fillStyle = COLS[C_GREEN]; cx.lineCap = 'round';
            cx.beginPath(); cx.arc(s.rx, s.ry, SR + 8, 0, TAU);
            cx.globalAlpha = 0.1; cx.fill();
            cx.globalAlpha = 0.95; cx.lineWidth = 2.4; cx.setLineDash(DASH_RING); cx.lineDashOffset = -G.vt * 24; cx.stroke();
            cx.setLineDash(NO_DASH);
            place(s.rx, s.ry, view.rotated ? Math.PI / 2 : 0, 1, 1);
            const bob = Math.sin(G.rt * 7) * 2.5;
            cx.beginPath(); cx.moveTo(0, -SR - 10 + bob); cx.lineTo(-6.5, -SR - 22 + bob); cx.lineTo(6.5, -SR - 22 + bob); cx.closePath();
            cx.globalAlpha = 0.95; cx.fill();
            cx.strokeStyle = '#ffffff'; cx.lineWidth = 1.2; cx.stroke();
            setBase();

            // aim guide while you have the puck; it heats up from yellow to red as the shot charges
            if (puck.carrier === s && s.stun <= 0) {
                const ang = assistAim(s), len = 60 + s.charge * 130, ex = puck.rx + Math.cos(ang) * len, ey = puck.ry + Math.sin(ang) * len;
                const hot = s.charging ? `rgb(255,${Math.round(210 - 130 * s.charge)},63)` : COLS[C_HOMEL];
                cx.strokeStyle = hot;
                cx.beginPath(); cx.moveTo(puck.rx, puck.ry); cx.lineTo(ex, ey);
                cx.globalAlpha = s.charging ? 0.22 : 0.12; cx.lineWidth = 9; cx.stroke();
                cx.globalAlpha = s.charging ? 1 : 0.7; cx.lineWidth = s.charging ? 4 : 3; cx.setLineDash(DASH_AIM); cx.stroke();
                cx.setLineDash(NO_DASH);
                if (s.charging) {
                    cx.beginPath(); cx.arc(s.rx, s.ry, SR + 14, -Math.PI / 2, -Math.PI / 2 + s.charge * TAU);
                    cx.globalAlpha = 0.25; cx.lineWidth = 9; cx.stroke();
                    cx.globalAlpha = 1; cx.lineWidth = 3.6; cx.stroke();
                }
            }
        }

        // sparks (additive), then confetti (normal)
        for (let i = 0; i < PT.n; i++) {
            if (PT.kind[i] !== 0) continue;
            const t = PT.life[i] / PT.max[i];
            cx.globalAlpha = Math.min(1, t * 1.8);
            blob(spr.glow[PT.col[i]], PT.x[i], PT.y[i], PT.size[i] * (2 + 4.4 * t));
        }
        cx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < PT.n; i++) {
            if (PT.kind[i] !== 1) continue;
            const t = PT.life[i] / PT.max[i], sz = PT.size[i];
            cx.globalAlpha = Math.min(1, t * 2.2);
            cx.fillStyle = COLS[PT.col[i]];
            place(PT.x[i], PT.y[i], PT.rot[i], 1, 1);
            const w = sz * 1.6 * (0.2 + 0.8 * Math.abs(Math.cos(PT.rot[i] * 1.3)));
            cx.fillRect(-w / 2, -sz * 0.45, w, sz * 0.9);
        }

        // full-screen colour flash (goals)
        if (G.fx > 0.01 && !reduce.on) {
            cx.setTransform(1, 0, 0, 1, 0, 0);
            cx.globalCompositeOperation = 'lighter';
            cx.globalAlpha = Math.min(1, G.fx * G.fx * 0.4);
            cx.fillStyle = COLS[G.fxCol];
            cx.fillRect(0, 0, canvas.width, canvas.height);
        }
        cx.globalCompositeOperation = 'source-over'; cx.globalAlpha = 1;
    }

    /* ----------------------------------------------------------------------
       Boot, the main loop and the frame governor
       ---------------------------------------------------------------------- */

    // Watches how expensive frames are. If they stay heavy it steps quality down (smaller
    // canvas, fewer particles, no reactive LED floor); with lots of headroom it climbs back.
    const gov = { cost: 4, ft: 16.7, warm: 120, bad: 0, good: 0, lockUp: 0, upAt: -1e9 };   // upAt: "never climbed yet"

    function setQuality(n) {
        q = n; QL = QUAL[n];
        if (PT.n > QL.parts) PT.n = QL.parts;
        gov.warm = 90; gov.bad = gov.good = 0; gov.cost = 4;
        view.w = 0;            // force resize() to rebuild everything at the new pixel density
        resize();
    }

    function govern(ft, cost, now) {
        if (fixedQ >= 0) return;
        if (gov.warm > 0) { gov.warm--; return; }
        gov.cost += (cost - gov.cost) * 0.08;
        gov.ft += (ft - gov.ft) * 0.05;
        const over = gov.cost > 9 || (gov.ft > 26 && gov.cost > 5);     // heavy frames, or slow frames that are really our fault
        const calm = gov.cost < 3.5 && gov.ft < 19;
        gov.bad = over ? gov.bad + 1 : 0;
        gov.good = calm ? gov.good + 1 : 0;
        if (gov.bad > 40 && q < QUAL.length - 1) {
            if (now - gov.upAt < 20000) gov.lockUp = now + 120000;       // we climbed and it didn't hold: stay down for a while
            setQuality(q + 1);
        } else if (gov.good > 900 && q > 0 && now > gov.lockUp) {
            gov.upAt = now;
            setQuality(q - 1);
        }
    }

    let last = 0, acc = 0;
    function loop(now) {
        requestAnimationFrame(loop);
        const t0 = performance.now();
        let fdt = (now - last) / 1000;
        last = now;
        if (!(fdt > 0)) return;
        if (fdt > 0.066) fdt = 0.066;            // after a stall (tab switch, GC) slow down rather than lurch

        if (G.paused) {
            if (G.dirty) { interp(acc / STEP); render(); G.dirty = false; }
            return;
        }
        if (G.freeze <= 0) {
            // advance the simulation in fixed slices; whatever is left over becomes the blend factor
            acc += fdt * G.ts;
            let n = 0;
            while (acc >= STEP && n < 8) { snapshot(); tick(STEP); acc -= STEP; n++; }
            if (acc >= STEP) acc = 0;            // can't keep up: drop the backlog instead of spiralling
        }
        interp(acc / STEP);
        visuals(fdt);
        render();
        G.dirty = false;
        govern(fdt * 1000, performance.now() - t0, now);
    }

    function boot() {
        bindUI();
        setMuted(audio.muted);
        resize();
        if (window.ResizeObserver) new ResizeObserver(resize).observe(field);
        window.addEventListener('resize', resize);
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { view.w = 0; resize(); });
        toMenu();
        requestAnimationFrame((t) => { last = t; loop(t); });
    }

    boot();
})();
