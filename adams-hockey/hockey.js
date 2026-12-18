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

    const TEAMS = [
        { name: 'AHG', main: '#4b5fe0', dark: '#1e2a80', light: '#9aa7ff', glow: 'rgba(75,95,224,' },
        { name: 'CPU', main: '#e0455a', dark: '#7a1626', light: '#ff9aa8', glow: 'rgba(224,69,90,' },
    ];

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
       View — canvas sizing, and the world <-> screen mapping (with rotation)
       ---------------------------------------------------------------------- */

    const canvas = $('#hk-canvas');
    const cx = canvas.getContext('2d');
    const field = $('#hk-field');
    const view = { w: 0, h: 0, dpr: 1, rotated: false, follow: false, camX: W / 2, s: 1, m: [1, 0, 0, 1, 0, 0] };
    const rinkCv = document.createElement('canvas');
    const trailCv = document.createElement('canvas');
    trailCv.width = W / 2; trailCv.height = H / 2;
    const trailCx = trailCv.getContext('2d');

    function resize() {
        const r = field.getBoundingClientRect();
        const w = Math.max(120, Math.round(r.width)), h = Math.max(120, Math.round(r.height));
        const dpr = Math.min(2, window.devicePixelRatio || 1);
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

    function updateCamera(dt) {
        if (!view.follow) return;
        let t = clamp(puck.x + puck.vx * 0.25, 0, W);
        if (!G.demo) {
            // never let the skater you're driving drift out of frame
            const lim = ((view.h / 2) / view.s) * 0.78, hx = skaters[0][G.hi].x;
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

    const keyVec = () => {
        let x = 0, y = 0;
        if (keys.has('ArrowLeft') || keys.has('KeyA')) x -= 1;
        if (keys.has('ArrowRight') || keys.has('KeyD')) x += 1;
        if (keys.has('ArrowUp') || keys.has('KeyW')) y -= 1;
        if (keys.has('ArrowDown') || keys.has('KeyS')) y += 1;
        if (x && y) { x *= Math.SQRT1_2; y *= Math.SQRT1_2; }
        return { x, y };
    };

    // Screen-space stick/keys -> world-space move vector (up on screen is always "up").
    function moveVec() {
        let sx = inp.joy.x, sy = inp.joy.y;
        if (!sx && !sy) { const k = keyVec(); sx = k.x; sy = k.y; }
        return view.rotated ? { x: -sy, y: sx } : { x: sx, y: sy };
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
            cdPickup: 0, cdCheck: 0, shield: 0, ai: freshAI(),
        };
    }

    function mkGoalie(team) {
        return {
            kind: 'goalie', team, inv: 0, r: GRAD,
            baseX: team === 0 ? GL + GOALIE_OFFSET : W - GL - GOALIE_OFFSET,
            x: 0, y: CY, vx: 0, vy: 0, targetY: CY, think: 0, react: 0, noise: 0, seenShot: -1,
        };
    }

    const skaters = [[mkSkater(0, 0), mkSkater(0, 1)], [mkSkater(1, 0), mkSkater(1, 1)]];
    const allSkaters = [...skaters[0], ...skaters[1]];
    const goalies = [mkGoalie(0), mkGoalie(1)];
    const bodies = [...allSkaters, ...goalies];
    const puck = { x: W / 2, y: CY, px: W / 2, py: CY, vx: 0, vy: 0, carrier: null, freeT: 0, still: 0, lastTeam: 0, shotId: 0, trail: [] };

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
        shake: 0, flash: [0, 0], t: 0,
    };

    /* ----------------------------------------------------------------------
       Particles, trails and screen messages
       ---------------------------------------------------------------------- */

    const parts = [];

    function spawn(x, y, n, o) {
        for (let i = 0; i < n && parts.length < 420; i++) {
            const a = (o.dir !== undefined ? o.dir + rnd(-(o.spread || 0.6), o.spread || 0.6) : rnd(0, TAU));
            const sp = rnd(o.min || 40, o.max || 200);
            const life = rnd(o.life * 0.6, o.life);
            parts.push({
                x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life, max: life,
                size: rnd(o.size * 0.6, o.size), color: Array.isArray(o.color) ? o.color[(Math.random() * o.color.length) | 0] : o.color,
                drag: o.drag || 0.2, grav: o.grav || 0,
            });
        }
    }

    const BRAND = ['#e0455a', '#4fd64a', '#4b5fe0', '#ffd23f', '#ffffff'];

    const msgEl = $('#hk-msg');
    function msg(text, tone, sub, secs) {
        const span = msgEl.firstElementChild;
        span.innerHTML = '';
        span.appendChild(document.createTextNode(text));
        if (sub) { const s = document.createElement('small'); s.textContent = sub; span.appendChild(s); }
        msgEl.className = 'hk-msg is-on is-' + (tone || 'neutral');
        // restart the pop animation
        span.style.animation = 'none'; void span.offsetWidth; span.style.animation = '';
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
        G.shake = Math.max(G.shake, 0.45);
        spawn((att.x + vic.x) / 2, (att.y + vic.y) / 2, 14, { dir: Math.atan2(ny, nx), spread: 1.6, min: 60, max: 260, life: 0.5, size: 3.2, color: ['#ffffff', '#cfe3f7'] });
        sfx.hit();
        if (!G.demo && (att.human || vic.human)) buzz(25);
    }

    /* ----------------------------------------------------------------------
       Puck handling: pick up, carry, shoot, pass, steal
       ---------------------------------------------------------------------- */

    function takePuck(s) {
        puck.carrier = s; puck.lastTeam = s.team; puck.freeT = 0;
        s.shield = 0.35; s.charging = false; s.charge = 0;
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
        spawn(puck.x, puck.y, 6, { dir: ang + Math.PI, spread: 0.7, min: 40, max: 160, life: 0.35, size: 2.4, color: '#ffffff' });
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
        spawn(s.x, s.y, 8, { dir: s.face + Math.PI, spread: 0.5, min: 60, max: 200, life: 0.4, size: 2.6, color: '#ffffff' });
        sfx.whoosh();
    }

    // Boards and net walls for the puck. Run after anything that can shove it around.
    function puckWalls(p, inNet) {
        const bi = collideBoards(p, PR, p.carrier ? 0 : inNet ? 0.05 : 0.78);
        if (bi > 140 && !p.carrier) {
            sfx.board(bi);
            if (bi > 320) spawn(p.x, p.y, 4, { min: 30, max: 120, life: 0.3, size: 2, color: '#ffffff' });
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
                if (sp0 > 280) { sfx.save(); spawn(p.x, p.y, 5, { min: 40, max: 150, life: 0.3, size: 2.2, color: '#ffffff' }); }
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
                s.ai = freshAI();
            }
            const g = goalies[t];
            g.x = g.baseX; g.y = g.targetY = CY; g.vy = 0; g.react = 0; g.think = 0;
        }
        Object.assign(puck, { x: W / 2, y: CY, px: W / 2, py: CY, vx: 0, vy: 0, carrier: null, freeT: 0, still: 0, trail: [] });
        G.hi = 0; G.switchLock = 0;
        trailCx.clearRect(0, 0, trailCv.width, trailCv.height);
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
        G.timer = G.demo ? 1.4 : 2.7;
        G.flash[1 - team] = 1.8;
        G.shake = 1;
        puck.carrier = null;
        for (const s of allSkaters) { s.charging = false; s.charge = 0; s.mx = s.my = 0; s.wantFace = null; }
        const nx = team === 0 ? W - 22 : 22;
        spawn(nx, CY, 60, { min: 80, max: 420, life: 1.6, size: 4.2, color: BRAND, drag: 0.5, grav: 140 });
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
        for (const s of allSkaters) if (!(s.human && !G.demo)) aiSkater(s, dt);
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
        const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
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

    function update(dt) {
        G.t += dt;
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
        if (G.msgT > 0) { G.msgT -= dt; if (G.msgT <= 0) clearMsg(); }
        G.shake = Math.max(0, G.shake - dt * 2.2);
        G.flash[0] = Math.max(0, G.flash[0] - dt);
        G.flash[1] = Math.max(0, G.flash[1] - dt);
        for (let i = parts.length - 1; i >= 0; i--) {
            const p = parts[i];
            p.life -= dt;
            if (p.life <= 0) { parts[i] = parts[parts.length - 1]; parts.pop(); continue; }
            const f = Math.pow(p.drag, dt);
            p.vx *= f; p.vy = p.vy * f + p.grav * dt;
            p.x += p.vx * dt; p.y += p.vy * dt;
        }
        updateTrails(dt);
        updateCamera(dt);
        updateHudClock();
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

    function updateHud() {
        setText(el.home, String(G.score[0]));
        setText(el.away, String(G.score[1]));
    }

    function updateHudClock() {
        let text;
        if (G.ot) text = 'OT';
        else {
            const s = Math.ceil(G.time);
            text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
        }
        setText(el.clock, text);
        el.clock.classList.toggle('is-low', !G.ot && !G.demo && G.time <= 10 && G.time > 0);
        el.clock.classList.toggle('is-ot', G.ot);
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
        parts.length = 0;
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
        parts.length = 0;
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
        keys.clear(); shootRelease();
        openOverlay(el.paused);
        el.resume.focus({ preventScroll: true });
    }

    function resumeGame() {
        if (!G.paused) return;
        G.paused = false;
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
        $('#hk-end-title').style.color = won ? '#9aa7ff' : '#ff9aa8';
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
       Rendering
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

    // The static rink (ice, markings, nets, boards) is painted once per resize.
    function buildRink() {
        const k = view.s * view.dpr;
        rinkCv.width = Math.max(1, Math.ceil((W + 2 * MARGIN) * k));
        rinkCv.height = Math.max(1, Math.ceil((H + 2 * MARGIN) * k));
        const c = rinkCv.getContext('2d');
        c.setTransform(k, 0, 0, k, MARGIN * k, MARGIN * k);
        c.clearRect(-MARGIN, -MARGIN, W + 2 * MARGIN, H + 2 * MARGIN);

        // arena glow behind the boards
        c.save();
        c.shadowColor = 'rgba(75,95,224,0.55)'; c.shadowBlur = 22 * k;
        c.fillStyle = '#0e1220';
        rr(c, -4, -4, W + 8, H + 8, CORNER + 4); c.fill();
        c.restore();

        // ice
        const ice = c.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, 640);
        ice.addColorStop(0, '#f5f9ff'); ice.addColorStop(1, '#c4daf2');
        c.fillStyle = ice;
        rr(c, 0, 0, W, H, CORNER); c.fill();

        c.save();
        rr(c, 0, 0, W, H, CORNER); c.clip();

        // old skate scratches
        const rand = seeded(7);
        c.lineWidth = 1; c.strokeStyle = 'rgba(120,150,190,0.16)';
        for (let i = 0; i < 70; i++) {
            const x = rand() * W, y = rand() * H, a = rand() * TAU, l = 60 + rand() * 220;
            c.beginPath(); c.moveTo(x, y);
            c.quadraticCurveTo(x + Math.cos(a + 0.4) * l * 0.5, y + Math.sin(a + 0.4) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
            c.stroke();
        }

        const RED = 'rgba(214,58,79,', BLUE = 'rgba(63,87,214,';
        // centre line + blue lines
        c.fillStyle = RED + '0.8)'; c.fillRect(W / 2 - 3.5, 0, 7, H);
        c.fillStyle = BLUE + '0.8)'; c.fillRect(330 - 4.5, 0, 9, H); c.fillRect(670 - 4.5, 0, 9, H);
        // goal lines
        c.fillStyle = RED + '0.85)'; c.fillRect(GL - 1.25, 0, 2.5, H); c.fillRect(W - GL - 1.25, 0, 2.5, H);

        // centre circle with the AHG mark
        c.strokeStyle = BLUE + '0.8)'; c.lineWidth = 3;
        c.beginPath(); c.arc(W / 2, CY, 70, 0, TAU); c.stroke();
        c.fillStyle = BLUE + '0.9)'; c.beginPath(); c.arc(W / 2, CY, 5, 0, TAU); c.fill();
        c.save();
        c.globalAlpha = 0.3; c.textAlign = 'center'; c.textBaseline = 'middle';
        c.font = '700 64px "Chakra Petch", "Inter", sans-serif';
        c.fillStyle = '#e0455a'; c.fillText('A', W / 2 - 50, CY + 2);
        c.fillStyle = '#4fd64a'; c.fillText('H', W / 2, CY + 2);
        c.fillStyle = '#4b5fe0'; c.fillText('G', W / 2 + 50, CY + 2);
        c.restore();

        // end-zone face-off circles
        for (const [fx, fy] of [[185, 150], [185, 350], [815, 150], [815, 350]]) {
            c.strokeStyle = RED + '0.6)'; c.lineWidth = 2.5;
            c.beginPath(); c.arc(fx, fy, 52, 0, TAU); c.stroke();
            c.fillStyle = RED + '0.85)'; c.beginPath(); c.arc(fx, fy, 6, 0, TAU); c.fill();
        }

        // creases and nets, drawn for the left end then mirrored
        for (const mirror of [false, true]) {
            c.save();
            if (mirror) { c.translate(W, 0); c.scale(-1, 1); }
            c.fillStyle = 'rgba(110,160,235,0.5)'; c.strokeStyle = RED + '0.85)'; c.lineWidth = 2.5;
            c.beginPath(); c.arc(GL, CY, 54, -Math.PI / 2, Math.PI / 2); c.closePath(); c.fill(); c.stroke();

            c.fillStyle = 'rgba(255,255,255,0.6)'; c.fillRect(0, CY - GH, GL, 2 * GH);
            c.strokeStyle = 'rgba(70,85,120,0.3)'; c.lineWidth = 1;
            c.beginPath();
            for (let x = 8; x < GL; x += 8) { c.moveTo(x, CY - GH); c.lineTo(x, CY + GH); }
            for (let y = CY - GH + 8; y < CY + GH; y += 8) { c.moveTo(0, y); c.lineTo(GL, y); }
            c.stroke();
            c.strokeStyle = '#d63a4f'; c.lineWidth = 4; c.lineCap = 'round';
            c.beginPath(); c.moveTo(0, CY - GH); c.lineTo(GL, CY - GH); c.lineTo(GL, CY + GH); c.lineTo(0, CY + GH); c.stroke();
            for (const py of [CY - GH, CY + GH]) {
                c.fillStyle = '#fff'; c.strokeStyle = '#d63a4f'; c.lineWidth = 3;
                c.beginPath(); c.arc(GL, py, 5, 0, TAU); c.fill(); c.stroke();
            }
            c.restore();
        }
        c.restore();

        // boards
        c.lineWidth = 14; c.strokeStyle = '#2a3352';
        rr(c, -7, -7, W + 14, H + 14, CORNER + 7); c.stroke();
        c.lineWidth = 2; c.strokeStyle = '#5a6aa0';
        rr(c, -14, -14, W + 28, H + 28, CORNER + 14); c.stroke();
        c.lineWidth = 2.5; c.strokeStyle = 'rgba(255,255,255,0.55)';
        rr(c, 0, 0, W, H, CORNER); c.stroke();
    }

    function updateTrails(dt) {
        const t = trailCx;
        t.save();
        t.scale(0.5, 0.5);
        t.strokeStyle = 'rgba(105,135,180,0.4)'; t.lineWidth = 2.4; t.lineCap = 'round';
        t.beginPath();
        for (const s of allSkaters) {
            if (Math.hypot(s.vx, s.vy) > 70 && s.px !== undefined) { t.moveTo(s.px, s.py); t.lineTo(s.x, s.y); }
        }
        t.stroke();
        t.restore();
        // slowly buff the ice back to clean
        G.fade = (G.fade || 0) + dt;
        if (G.fade > 0.12) {
            G.fade = 0;
            t.save(); t.globalCompositeOperation = 'destination-out'; t.fillStyle = 'rgba(0,0,0,0.07)';
            t.fillRect(0, 0, trailCv.width, trailCv.height); t.restore();
        }
        // puck trail
        puck.trail.push(puck.x, puck.y);
        if (puck.trail.length > 14) puck.trail.splice(0, 2);
    }

    function drawSkater(s) {
        const team = TEAMS[s.team];
        cx.save();
        cx.translate(s.x, s.y);

        // shadow
        cx.fillStyle = 'rgba(30,45,80,0.22)';
        cx.beginPath(); cx.ellipse(2, 4, 14, 15, 0, 0, TAU); cx.fill();

        // "this one is yours" ring
        if (s.human && !G.demo) {
            cx.save();
            cx.strokeStyle = 'rgba(79,214,74,0.95)'; cx.lineWidth = 2.5;
            cx.setLineDash([6, 5]); cx.lineDashOffset = -G.t * 22;
            cx.beginPath(); cx.arc(0, 0, SR + 7, 0, TAU); cx.stroke();
            cx.fillStyle = 'rgba(79,214,74,0.12)'; cx.fill();
            cx.restore();
        }

        // dash streaks
        if (s.dash > 0) {
            cx.save(); cx.rotate(s.face);
            cx.strokeStyle = 'rgba(255,255,255,0.7)'; cx.lineWidth = 2; cx.lineCap = 'round';
            for (const y of [-9, 0, 9]) { cx.beginPath(); cx.moveTo(-14, y); cx.lineTo(-38 - Math.abs(y), y); cx.stroke(); }
            cx.restore();
        }

        cx.rotate(s.face);
        // stick
        cx.lineCap = 'round';
        cx.strokeStyle = '#b88a5a'; cx.lineWidth = 3;
        cx.beginPath(); cx.moveTo(0, 10); cx.lineTo(STICK - 3, 3); cx.stroke();
        cx.strokeStyle = '#23262f'; cx.lineWidth = 3.6;
        cx.beginPath(); cx.moveTo(STICK - 3, 3); cx.lineTo(STICK + 1, -3.5); cx.stroke();

        // body, sleeve stripes, helmet
        cx.fillStyle = s.stun > 0 ? '#8d93a6' : team.main;
        cx.strokeStyle = team.dark; cx.lineWidth = 2;
        cx.beginPath(); cx.ellipse(0, 0, 10, 15, 0, 0, TAU); cx.fill(); cx.stroke();
        cx.strokeStyle = 'rgba(255,255,255,0.9)'; cx.lineWidth = 2.4;
        cx.beginPath(); cx.moveTo(-3, -14); cx.lineTo(-3, -9); cx.moveTo(-3, 9); cx.lineTo(-3, 14); cx.stroke();
        cx.fillStyle = team.light; cx.strokeStyle = team.dark; cx.lineWidth = 1.5;
        cx.beginPath(); cx.arc(1, 0, 6.6, 0, TAU); cx.fill(); cx.stroke();
        cx.fillStyle = 'rgba(255,255,255,0.55)';
        cx.beginPath(); cx.arc(2.5, -2, 2, 0, TAU); cx.fill();
        cx.restore();

        // stunned: little stars circling
        if (s.stun > 0) {
            cx.fillStyle = '#ffd23f';
            for (let i = 0; i < 3; i++) {
                const a = G.t * 6 + (i * TAU) / 3;
                cx.beginPath(); cx.arc(s.x + Math.cos(a) * 15, s.y + Math.sin(a) * 15, 2.6, 0, TAU); cx.fill();
            }
        }
    }

    function drawGoalie(g) {
        const team = TEAMS[g.team];
        cx.save();
        cx.translate(g.x, g.y);
        cx.fillStyle = 'rgba(30,45,80,0.22)';
        cx.beginPath(); cx.ellipse(2, 4, 14, 23, 0, 0, TAU); cx.fill();
        if (g.team === 1) cx.rotate(Math.PI);
        // pads
        cx.fillStyle = '#f4f7fb'; cx.strokeStyle = '#8a97b3'; cx.lineWidth = 1.5;
        cx.beginPath(); cx.ellipse(2, 0, 9, 22, 0, 0, TAU); cx.fill(); cx.stroke();
        // body
        cx.fillStyle = team.main; cx.strokeStyle = team.dark; cx.lineWidth = 2;
        cx.beginPath(); cx.ellipse(-1, 0, 8, 14, 0, 0, TAU); cx.fill(); cx.stroke();
        // blocker + glove
        cx.fillStyle = team.dark;
        cx.beginPath(); cx.arc(7, -16, 5, 0, TAU); cx.arc(7, 16, 5.5, 0, TAU); cx.fill();
        // mask
        cx.fillStyle = '#ffffff'; cx.strokeStyle = team.dark; cx.lineWidth = 1.5;
        cx.beginPath(); cx.arc(0, 0, 6.4, 0, TAU); cx.fill(); cx.stroke();
        cx.restore();
    }

    function drawPuck() {
        const p = puck, sp = Math.hypot(p.vx, p.vy);
        if (sp > 380 && !p.carrier) {
            cx.strokeStyle = 'rgba(20,24,40,0.28)'; cx.lineWidth = PR * 1.4; cx.lineCap = 'round';
            cx.beginPath();
            for (let i = 0; i < p.trail.length; i += 2) { if (i === 0) cx.moveTo(p.trail[i], p.trail[i + 1]); else cx.lineTo(p.trail[i], p.trail[i + 1]); }
            cx.stroke();
        }
        cx.fillStyle = 'rgba(30,45,80,0.3)';
        cx.beginPath(); cx.ellipse(p.x + 1.5, p.y + 2.5, PR, PR * 0.9, 0, 0, TAU); cx.fill();
        cx.fillStyle = '#12141b'; cx.strokeStyle = '#000'; cx.lineWidth = 1.2;
        cx.beginPath(); cx.arc(p.x, p.y, PR, 0, TAU); cx.fill(); cx.stroke();
        cx.strokeStyle = 'rgba(255,255,255,0.35)'; cx.lineWidth = 1.4;
        cx.beginPath(); cx.arc(p.x, p.y, PR - 2.2, Math.PI * 1.1, Math.PI * 1.7); cx.stroke();
    }

    function drawAim() {
        if (G.demo || G.state === 'over') return;
        const s = skaters[0][G.hi];
        if (puck.carrier !== s || s.stun > 0) return;
        const ang = assistAim(s), len = 60 + s.charge * 130;
        cx.save();
        cx.lineCap = 'round';
        cx.setLineDash([2, 9]);
        cx.strokeStyle = s.charging ? `rgba(255,${Math.round(210 - 130 * s.charge)},63,0.95)` : 'rgba(75,95,224,0.55)';
        cx.lineWidth = s.charging ? 4 : 3;
        cx.beginPath(); cx.moveTo(puck.x, puck.y); cx.lineTo(puck.x + Math.cos(ang) * len, puck.y + Math.sin(ang) * len); cx.stroke();
        if (s.charging) {
            cx.setLineDash([]);
            cx.strokeStyle = `rgba(255,${Math.round(210 - 130 * s.charge)},63,0.95)`; cx.lineWidth = 3.5;
            cx.beginPath(); cx.arc(s.x, s.y, SR + 12, -Math.PI / 2, -Math.PI / 2 + s.charge * TAU); cx.stroke();
        }
        cx.restore();
    }

    function render() {
        const d = view.dpr, m = view.m;
        cx.setTransform(1, 0, 0, 1, 0, 0);
        cx.clearRect(0, 0, canvas.width, canvas.height);
        cx.setTransform(m[0] * d, m[1] * d, m[2] * d, m[3] * d, m[4] * d, m[5] * d);
        if (G.shake > 0.01) cx.translate((Math.random() - 0.5) * G.shake * 7, (Math.random() - 0.5) * G.shake * 7);

        cx.drawImage(rinkCv, -MARGIN, -MARGIN, W + 2 * MARGIN, H + 2 * MARGIN);
        cx.drawImage(trailCv, 0, 0, W, H);

        // goal light: the net that just let one in flashes
        for (let t = 0; t < 2; t++) {
            if (G.flash[t] <= 0) continue;
            const on = Math.floor(G.flash[t] * 6) % 2 === 0;
            if (!on) continue;
            cx.fillStyle = 'rgba(255,70,90,0.5)';
            cx.fillRect(t === 0 ? 0 : W - GL, CY - GH, GL, 2 * GH);
        }

        for (const g of goalies) drawGoalie(g);
        for (const s of allSkaters) if (!s.human || G.demo) drawSkater(s);
        for (const s of allSkaters) if (s.human && !G.demo) drawSkater(s);
        drawPuck();
        drawAim();

        for (const p of parts) {
            cx.globalAlpha = clamp(p.life / p.max, 0, 1);
            cx.fillStyle = p.color;
            cx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
        }
        cx.globalAlpha = 1;
    }

    /* ----------------------------------------------------------------------
       Boot
       ---------------------------------------------------------------------- */

    let last = 0;
    function loop(now) {
        requestAnimationFrame(loop);
        const dt = clamp((now - last) / 1000, 0, 1 / 20);
        last = now;
        if (dt <= 0) return;
        if (!G.paused) update(dt);
        inp.shootDown = inp.shootUp = inp.passDown = inp.checkDown = inp.switchDown = false;
        render();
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
