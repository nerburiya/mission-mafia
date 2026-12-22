/*
 * 게임 화면: 맵 그리기, 터치 조이스틱 이동, 시야(어둠), 다른 친구 위치 부드럽게 보여주기
 */
(function () {
  const M = window.GameMap;
  const T = M.TILE;
  const INTERP_DELAY = 120; // ms. 다른 친구 위치를 이만큼 늦게 보여주면 끊김 없이 부드러움
  const SEND_EVERY = 66;    // ms. 내 위치를 서버로 보내는 간격 (초당 15번)
  const VIEW_TILES = 9;     // 화면 짧은 쪽에 보이는 칸 수
  const NEAR_RANGE = T * 1.4; // 미션 장소에 이만큼 가까이 가면 미션 창
  const STATION_STYLE = {
    choice: { color: '#3e63dd', mark: '?' },
    text:   { color: '#8e4ec6', mark: 'A' },
    action: { color: '#30a46c', mark: '★' },
    photo:  { color: '#f76b15', mark: '📷' },
    speak:  { color: '#d6409f', mark: '📣' },
  };

  // 방마다 장식 (밟고 지나갈 수 있는 그림)
  const DECOR = {
    cafe(ctx) {
      [[16.2, 3.6], [23.8, 3.6], [16.2, 8.4], [23.8, 8.4]].forEach(([x, y]) => {
        ctx.fillStyle = '#b98f5e';
        ctx.beginPath(); ctx.ellipse(x * T, y * T, T * 0.75, T * 0.5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#d6b07f';
        ctx.beginPath(); ctx.ellipse(x * T, y * T - 4, T * 0.75, T * 0.5, 0, 0, Math.PI * 2); ctx.fill();
      });
    },
    sci(ctx) {
      ctx.fillStyle = '#4e7c84'; ctx.fillRect(2.4 * T, 2.15 * T, 7.2 * T, 0.8 * T);
      ['#7bdcb5', '#f78da7', '#8ed1fc', '#fcb900'].forEach((c, i) => {
        ctx.fillStyle = c;
        ctx.beginPath(); ctx.arc((3.3 + i * 1.8) * T, 2.45 * T, 7, 0, Math.PI * 2); ctx.fill();
      });
      ctx.fillStyle = '#9fbfc4'; ctx.fillRect(4 * T, 5.2 * T, 4 * T, 1.1 * T);
    },
    lib(ctx) {
      ctx.fillStyle = '#6d4c35'; ctx.fillRect(29.3 * T, 2.1 * T, 8.4 * T, 0.85 * T);
      const books = ['#e5484d', '#3e63dd', '#30a46c', '#ffc53d', '#8e4ec6', '#f76b15'];
      for (let i = 0; i < 34; i++) {
        ctx.fillStyle = books[(i * 7) % books.length];
        ctx.fillRect(29.5 * T + i * 11.5, 2.2 * T, 8, 0.6 * T);
      }
      ctx.fillStyle = '#a07c5c'; ctx.fillRect(31.5 * T, 5 * T, 4 * T, 1.3 * T);
    },
    office(ctx) {
      [[2.6, 19.3], [6.6, 19.3], [2.6, 23], [6.6, 23]].forEach(([x, y]) => {
        ctx.fillStyle = '#8c7a66'; ctx.fillRect(x * T, y * T, 3 * T, 1.2 * T);
        ctx.fillStyle = '#2b2f3a'; ctx.fillRect((x + 1.1) * T, (y + 0.15) * T, 0.8 * T, 0.5 * T);
      });
    },
    nurse(ctx) {
      [[20.4, 19.6], [20.4, 22.6]].forEach(([x, y]) => {
        ctx.fillStyle = '#ffffff'; ctx.fillRect(x * T, y * T, 1.7 * T, 2.4 * T);
        ctx.fillStyle = '#9ecbff'; ctx.fillRect(x * T, (y + 0.9) * T, 1.7 * T, 1.5 * T);
        ctx.fillStyle = '#f2f2f2'; ctx.fillRect((x + 0.25) * T, (y + 0.15) * T, 1.2 * T, 0.5 * T);
      });
      ctx.fillStyle = '#e5484d';
      ctx.fillRect(16.4 * T, 20 * T + 10, 30, 10); ctx.fillRect(16.4 * T + 10, 20 * T, 10, 30);
    },
    elec(ctx, t) {
      ctx.fillStyle = '#5b6070'; ctx.fillRect(29.3 * T, 18.1 * T, 8.4 * T, 0.9 * T);
      for (let i = 0; i < 8; i++) {
        const on = Math.sin(t * 3 + i * 1.7) > -0.3;
        ctx.fillStyle = on ? (i % 3 ? '#4cd964' : '#ffcc00') : '#3a3d48';
        ctx.beginPath(); ctx.arc((29.9 + i) * T, 18.5 * T, 5, 0, Math.PI * 2); ctx.fill();
      }
    },
  };

  class Game {
    constructor(canvas, hooks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.fog = document.createElement('canvas');
      this.fogCtx = this.fog.getContext('2d');
      this.hooks = hooks; // { send(move), onRoomChange(name) }
      this.players = new Map();  // id -> 정보(이름, 그림, 색)
      this.buffers = new Map();  // id -> 위치 기록
      this.meId = null;
      this.me = { x: 0, y: 0, dir: 1, moving: false };
      this.input = { jx: 0, jy: 0, keys: new Set() };
      this.joy = null;
      this.running = false;
      this.lastSend = 0;
      this.lastSent = null;
      this.roomName = '';
      this.stations = [];
      this.tasks = new Map(); // mid -> 내 미션
      this.paused = false;    // 미션 창이 열려 있으면 멈춤
      this.nearMid = null;
      // 임포스터 모드
      this.mode = 'coop';
      this.role = 'crew';
      this.mates = new Set();     // 같은 편 임포스터
      this.ghostIds = new Set();  // 유령이 된 친구
      this.meGhost = false;
      this.bodies = [];           // 얼음 조각상
      this.sabotage = null;       // 지금 일어난 방해
      this.ctxKey = '';
      this._bindInput();
      this._onResize = () => this.resize();
      window.addEventListener('resize', this._onResize);
      this.resize();
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth, h = window.innerHeight;
      this.dpr = dpr; this.vw = w; this.vh = h;
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
      this.fog.width = this.canvas.width; this.fog.height = this.canvas.height;
      this.zoom = Math.min(w, h) / (T * VIEW_TILES);
    }

    setPlayers(list) {
      const ids = new Set();
      list.forEach((p) => {
        ids.add(p.id);
        this.players.set(p.id, p);
        Avatar.getImage(p.img); // 미리 불러오기
      });
      for (const id of [...this.players.keys()]) if (!ids.has(id)) { this.players.delete(id); this.buffers.delete(id); }
    }

    start(meId, full) {
      this.meId = meId;
      this.buffers.clear();
      this.ghostIds.clear();
      const now = performance.now();
      let found = false;
      full.players.forEach((p) => {
        if (p.g) this.ghostIds.add(p.id);
        if (p.id === meId) {
          found = true;
          this.me.x = p.x; this.me.y = p.y; this.me.dir = p.d; this.me.moving = false;
          this.meGhost = !!p.g;
        } else this.buffers.set(p.id, [{ t: now, x: p.x, y: p.y, d: p.d, m: p.m }]);
      });
      if (!found) { // 관전하는 선생님은 급식실에서 시작
        const E = M.POINTS.emergency;
        this.me.x = E.x; this.me.y = E.y + T * 1.5; this.meGhost = false;
      }
      if ('bodies' in full) this.bodies = full.bodies || [];
      if ('sabotage' in full) this.sabotage = full.sabotage;
      if (full.mode) this.mode = full.mode;
      this.ctxKey = '';
      this.lastSent = null;
      if (!this.running) {
        this.running = true;
        this.prev = performance.now();
        requestAnimationFrame((ts) => this._frame(ts));
      }
    }

    stop() { this.running = false; this.joy = null; this.input.jx = this.input.jy = 0; }

    setStations(list) { this.stations = list || []; }
    setRole(info) {
      this.role = info.role;
      this.mates = new Set(info.mates || []);
      if (info.mode) this.mode = info.mode;
      this.ctxKey = '';
    }
    setBodies(list) { this.bodies = list || []; }
    setSabotage(s) { this.sabotage = s; }
    // 유령이나 관전자는 벽 너머와 유령까지 모두 봄
    _seeAll() { return this.meGhost || this.role === 'spectator'; }
    _commsDown() { return this.sabotage && this.sabotage.type === 'comms' && this.role === 'crew'; }

    // 지금 누를 수 있는 버튼 (얼리기, 신고, 비상 회의, 고치기)
    _context() {
      const c = {};
      if (this.mode !== 'mafia' || this.role === 'spectator' || this.meGhost || this.paused) return c;
      const me = this.me;
      const rt = performance.now() - INTERP_DELAY;
      if (this.role === 'impostor') {
        let best = null, bd = M.FREEZE_RANGE;
        for (const [id, buf] of this.buffers) {
          if (this.mates.has(id) || this.ghostIds.has(id) || !buf.length) continue;
          const p = this._remotePos(buf, rt);
          const d = Math.hypot(p.x - me.x, p.y - me.y);
          if (d < bd && M.lineOfSight(me.x, me.y - 10, p.x, p.y - 10)) { bd = d; best = id; }
        }
        if (best) c.freeze = best;
      }
      for (const b of this.bodies) {
        if (Math.hypot(b.x - me.x, b.y - me.y) < M.REPORT_RANGE && M.lineOfSight(me.x, me.y - 10, b.x, b.y - 10)) { c.report = b.id; break; }
      }
      const E = M.POINTS.emergency;
      if (Math.hypot(E.x - me.x, E.y - me.y) < M.USE_RANGE) c.emergency = true;
      if (this.sabotage) {
        const P = M.POINTS[this.sabotage.type];
        if (Math.hypot(P.x - me.x, P.y - me.y) < M.USE_RANGE) c.fix = true;
      }
      return c;
    }

    // 비상 버튼, 정전·통신 고치는 곳
    _drawPoints(ctx, t) {
      if (this.mode !== 'mafia') return;
      const E = M.POINTS.emergency;
      ctx.save();
      ctx.translate(E.x, E.y);
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      ctx.beginPath(); ctx.ellipse(0, 12, 30, 9, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#8d8f9c'; ctx.beginPath(); ctx.ellipse(0, 4, 28, 13, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#b7b9c4'; ctx.beginPath(); ctx.ellipse(0, -2, 28, 13, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#b5161b'; ctx.beginPath(); ctx.ellipse(0, -6, 15, 8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#e5484d'; ctx.beginPath(); ctx.ellipse(0, -10, 15, 8, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.beginPath(); ctx.ellipse(-5, -12, 5, 2.5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      for (const type of ['lights', 'comms']) {
        const P = M.POINTS[type];
        const active = this.sabotage && this.sabotage.type === type;
        const blink = active && Math.sin(t * 8) > 0;
        ctx.save();
        ctx.translate(P.x, P.y);
        if (active) {
          ctx.fillStyle = `rgba(229,72,77,${blink ? 0.45 : 0.2})`;
          ctx.beginPath(); ctx.arc(0, -10, 40, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = 'rgba(0,0,0,0.22)';
        ctx.beginPath(); ctx.ellipse(0, 10, 18, 6, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#5b6070';
        Avatar.roundRect(ctx, -16, -34, 32, 42, 5); ctx.fill();
        ctx.fillStyle = blink ? '#ff5a5f' : (type === 'lights' ? '#ffcc00' : '#7ee2a8');
        ctx.font = '900 18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(type === 'lights' ? '⚡' : '📡', 0, -13);
        if (type === 'comms') { ctx.strokeStyle = '#9aa0b2'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(10, -34); ctx.lineTo(14, -50); ctx.stroke(); }
        ctx.restore();
      }
    }

    // 얼음 조각상
    _drawBody(ctx, b, t) {
      const info = this.players.get(b.id) || { name: '?' };
      const fy = b.y + M.PLAYER_RADIUS * 0.6;
      Avatar.drawUnit(ctx, info, b.x, fy, { t: 0, moving: false, dir: 1, showName: false });
      ctx.save();
      ctx.fillStyle = 'rgba(150,215,255,0.5)';
      ctx.strokeStyle = 'rgba(225,245,255,0.95)'; ctx.lineWidth = 2.5;
      Avatar.roundRect(ctx, b.x - 30, fy - 84, 60, 92, 12); ctx.fill(); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(b.x - 18, fy - 70); ctx.lineTo(b.x - 8, fy - 80); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(b.x - 20, fy - 56); ctx.lineTo(b.x - 4, fy - 72); ctx.stroke();
      ctx.font = '700 18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('❄', b.x + 18, fy - 76 + Math.sin(t * 3) * 2);
      ctx.restore();
    }
    setTasks(list) {
      this.tasks = new Map((list || []).map((t) => [t.mid, t]));
      this.nearMid = undefined; // 다시 계산
    }
    setPaused(on) {
      this.paused = on;
      if (on) { this.joy = null; this.input.jx = this.input.jy = 0; this.input.keys.clear(); }
    }

    _nearestOpenTask(maxDist) {
      let best = null, bd = maxDist;
      for (const t of this.tasks.values()) {
        if (t.done) continue;
        const d = Math.hypot(t.x - this.me.x, t.y - this.me.y);
        if (d < bd) { bd = d; best = t; }
      }
      return best;
    }

    _drawStation(ctx, st, t) {
      const mine = this.tasks.get(st.id);
      const style = STATION_STYLE[st.type] || STATION_STYLE.choice;
      ctx.save();
      ctx.translate(st.x, st.y);
      if (mine && !mine.done) {
        const pulse = 0.5 + Math.sin(t * 4) * 0.5;
        ctx.strokeStyle = `rgba(255,197,61,${0.45 + pulse * 0.45})`;
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.ellipse(0, 8, 26 + pulse * 4, 10 + pulse * 1.5, 0, 0, Math.PI * 2); ctx.stroke();
      }
      if (!mine) ctx.globalAlpha = 0.55;
      ctx.fillStyle = 'rgba(0,0,0,0.2)';
      ctx.beginPath(); ctx.ellipse(0, 8, 16, 5, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#5b5f6e';
      ctx.fillRect(-3, -14, 6, 22);
      ctx.fillStyle = style.color;
      Avatar.roundRect(ctx, -18, -40, 36, 28, 6); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 2;
      Avatar.roundRect(ctx, -18, -40, 36, 28, 6); ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = '900 18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(style.mark, 0, -25);
      if (mine && mine.done) {
        ctx.fillStyle = '#30a46c';
        ctx.beginPath(); ctx.arc(14, -40, 10, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(9, -40); ctx.lineTo(13, -36); ctx.lineTo(19, -44); ctx.stroke();
      }
      ctx.restore();
    }

    applySnapshot(snap) {
      const now = performance.now();
      const seen = new Set();
      for (const [id, x, y, d, m, g] of snap.p) {
        seen.add(id);
        if (g) this.ghostIds.add(id); else this.ghostIds.delete(id);
        if (id === this.meId) { this.meGhost = !!g; continue; }
        let buf = this.buffers.get(id);
        if (!buf) { buf = []; this.buffers.set(id, buf); }
        buf.push({ t: now, x, y, d, m });
        if (buf.length > 12) buf.shift();
      }
      for (const id of [...this.buffers.keys()]) if (!seen.has(id)) this.buffers.delete(id);
    }

    correct(pos) { this.me.x = pos.x; this.me.y = pos.y; }

    _remotePos(buf, rt) {
      if (buf.length === 1 || rt <= buf[0].t) return buf[0];
      for (let i = buf.length - 2; i >= 0; i--) {
        const a = buf[i], b = buf[i + 1];
        if (rt >= a.t) {
          if (rt >= b.t) return b;
          const k = (rt - a.t) / (b.t - a.t || 1);
          return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, d: b.d, m: b.m };
        }
      }
      return buf[buf.length - 1];
    }

    // ───────── 입력 ─────────
    _bindInput() {
      const c = this.canvas;
      const R = 56;
      c.addEventListener('pointerdown', (e) => {
        if (this.joy || this.paused) return;
        c.setPointerCapture(e.pointerId);
        this.joy = { id: e.pointerId, bx: e.clientX, by: e.clientY, kx: e.clientX, ky: e.clientY };
        e.preventDefault();
      });
      c.addEventListener('pointermove', (e) => {
        const j = this.joy;
        if (!j || j.id !== e.pointerId) return;
        let dx = e.clientX - j.bx, dy = e.clientY - j.by;
        const len = Math.hypot(dx, dy);
        if (len > R) { // 손가락을 멀리 끌면 받침도 따라옴
          j.bx = e.clientX - (dx / len) * R; j.by = e.clientY - (dy / len) * R;
          dx = e.clientX - j.bx; dy = e.clientY - j.by;
        }
        j.kx = e.clientX; j.ky = e.clientY;
        const l2 = Math.hypot(dx, dy);
        const mag = l2 < R * 0.15 ? 0 : Math.min(1, l2 / R);
        this.input.jx = l2 ? (dx / l2) * mag : 0;
        this.input.jy = l2 ? (dy / l2) * mag : 0;
        e.preventDefault();
      });
      const end = (e) => {
        if (this.joy && this.joy.id === e.pointerId) { this.joy = null; this.input.jx = this.input.jy = 0; }
      };
      c.addEventListener('pointerup', end);
      c.addEventListener('pointercancel', end);
      window.addEventListener('keydown', (e) => {
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (this.running && !this.paused) this.input.keys.add(e.key.toLowerCase());
      });
      window.addEventListener('keyup', (e) => this.input.keys.delete(e.key.toLowerCase()));
      window.addEventListener('blur', () => { this.input.keys.clear(); this.joy = null; this.input.jx = this.input.jy = 0; });
    }

    _direction() {
      if (this.paused) return { x: 0, y: 0 };
      const k = this.input.keys;
      let x = this.input.jx, y = this.input.jy;
      const kx = (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
      const ky = (k.has('s') || k.has('arrowdown') ? 1 : 0) - (k.has('w') || k.has('arrowup') ? 1 : 0);
      if (kx || ky) { const l = Math.hypot(kx, ky); x = kx / l; y = ky / l; }
      return { x, y };
    }

    // ───────── 매 프레임 ─────────
    _frame(ts) {
      if (!this.running) return;
      const dt = Math.min(0.05, (ts - this.prev) / 1000);
      this.prev = ts;
      this._update(dt, ts);
      this._render(ts);
      requestAnimationFrame((t) => this._frame(t));
    }

    _update(dt, ts) {
      const d = this._direction();
      const me = this.me;
      const moving = Math.hypot(d.x, d.y) > 0.01;
      if (moving) {
        const p = M.moveWithCollision(me.x, me.y, d.x * M.PLAYER_SPEED * dt, d.y * M.PLAYER_SPEED * dt, M.PLAYER_RADIUS);
        me.x = p.x; me.y = p.y;
        if (Math.abs(d.x) > 0.1) me.dir = d.x < 0 ? -1 : 1;
      }
      me.moving = moving;

      if (ts - this.lastSend > SEND_EVERY) {
        const msg = { x: Math.round(me.x), y: Math.round(me.y), d: me.dir, m: moving ? 1 : 0 };
        const ls = this.lastSent;
        const changed = !ls || ls.x !== msg.x || ls.y !== msg.y || ls.d !== msg.d || ls.m !== msg.m;
        if (changed || ts - this.lastSend > 1000) {
          this.hooks.send(msg);
          this.lastSent = msg;
          this.lastSend = ts;
        }
      }

      // 지금 있는 방 이름
      const tx = Math.floor(me.x / T), ty = Math.floor(me.y / T);
      const ai = M.area[ty] ? M.area[ty][tx] : -1;
      const name = ai >= 0 ? M.rooms[ai].name : '복도';
      if (name !== this.roomName) { this.roomName = name; this.hooks.onRoomChange(name); }

      const near = this._nearestOpenTask(NEAR_RANGE);
      const nearMid = near ? near.mid : null;
      if (nearMid !== this.nearMid) { this.nearMid = nearMid; this.hooks.onNear(near); }

      const c = this._context();
      const key = JSON.stringify(c);
      if (key !== this.ctxKey) { this.ctxKey = key; if (this.hooks.onContext) this.hooks.onContext(c); }
    }

    // 빛줄기를 칸 단위로 정확히 따라가서 처음 닿는 벽에서 멈춤
    _castRay(cx, cy, dx, dy, R) {
      let tx = Math.floor(cx / T), ty = Math.floor(cy / T);
      const stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1;
      const tDeltaX = dx !== 0 ? Math.abs(T / dx) : Infinity;
      const tDeltaY = dy !== 0 ? Math.abs(T / dy) : Infinity;
      let tMaxX = dx !== 0 ? ((dx > 0 ? (tx + 1) * T - cx : cx - tx * T) / Math.abs(dx)) : Infinity;
      let tMaxY = dy !== 0 ? ((dy > 0 ? (ty + 1) * T - cy : cy - ty * T) / Math.abs(dy)) : Infinity;
      while (true) {
        const t = Math.min(tMaxX, tMaxY);
        if (t >= R) return R;
        if (tMaxX < tMaxY) { tMaxX += tDeltaX; tx += stepX; } else { tMaxY += tDeltaY; ty += stepY; }
        if (M.isSolidTile(tx, ty)) return t; // 벽에 닿는 지점
      }
    }

    _visionPolygon(cx, cy, R) {
      const pts = [];
      const N = 200;
      for (let i = 0; i < N; i++) {
        const a = (i / N) * Math.PI * 2;
        const dx = Math.cos(a), dy = Math.sin(a);
        const dist = this._castRay(cx, cy, dx, dy, R);
        pts.push(cx + dx * dist, cy + dy * dist);
      }
      return pts;
    }

    _render(ts) {
      const ctx = this.ctx, t = ts / 1000;
      const z = this.zoom * this.dpr;
      const me = this.me;
      const camX = me.x - this.vw / 2 / this.zoom;
      const camY = me.y - 30 - this.vh / 2 / this.zoom;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#151827';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.setTransform(z, 0, 0, z, -camX * z, -camY * z);

      // 보이는 칸만 그리기
      const x0 = Math.max(0, Math.floor(camX / T) - 1), x1 = Math.min(M.COLS - 1, Math.ceil((camX + this.vw / this.zoom) / T) + 1);
      const y0 = Math.max(0, Math.floor(camY / T) - 1), y1 = Math.min(M.ROWS - 1, Math.ceil((camY + this.vh / this.zoom) / T) + 1);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (M.grid[y][x] !== 1) continue;
          const ai = M.area[y][x];
          const base = ai >= 0 ? M.rooms[ai].color : M.HALL_COLOR;
          ctx.fillStyle = base;
          ctx.fillRect(x * T, y * T, T + 0.5, T + 0.5);
          if ((x + y) % 2 === 0) { ctx.fillStyle = 'rgba(0,0,0,0.035)'; ctx.fillRect(x * T, y * T, T, T); }
        }
      }
      // 장식 좌표는 처음 맵(40×28) 기준이라 넓힌 비율만큼 키워서 그림
      ctx.save(); ctx.scale(1.3, 1.3);
      M.rooms.forEach((r) => { if (DECOR[r.id]) DECOR[r.id](ctx, t); });
      ctx.restore();
      this.stations.forEach((st) => this._drawStation(ctx, st, t));
      this._drawPoints(ctx, t);
      // 방 이름
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = '800 34px sans-serif';
      ctx.fillStyle = 'rgba(40,40,60,0.18)';
      M.rooms.forEach((r) => ctx.fillText(r.name, (r.x + r.w / 2) * T, (r.y + r.h - 1) * T));

      // 시야 안의 친구들 + 나 (아래에 있는 사람이 앞에 보이게)
      const seeAll = this._seeAll();
      const lightsOut = this.sabotage && this.sabotage.type === 'lights' && this.role === 'crew' && !this.meGhost;
      const R = M.VISION_RADIUS * (lightsOut ? M.LIGHTS_VISION : 1);
      const visible = (x, y) => seeAll || (Math.hypot(x - me.x, y - me.y) <= R * 0.95 && M.lineOfSight(me.x, me.y - 10, x, y - 10));
      const rt = performance.now() - INTERP_DELAY;
      const list = [];
      for (const [id, buf] of this.buffers) {
        const info = this.players.get(id);
        if (!info || !buf.length) continue;
        const ghost = this.ghostIds.has(id);
        if (ghost && !seeAll) continue; // 살아 있는 사람에게 유령은 안 보임
        const p = this._remotePos(buf, rt);
        if (!visible(p.x, p.y)) continue;
        list.push({ info, x: p.x, y: p.y, d: p.d, m: p.m, me: false, ghost, mate: this.mates.has(id) });
      }
      for (const b of this.bodies) if (visible(b.x, b.y)) list.push({ body: b, y: b.y });
      if (this.role !== 'spectator') {
        const meInfo = this.players.get(this.meId) || { name: '나' };
        list.push({ info: meInfo, x: me.x, y: me.y, d: me.dir, m: me.moving, me: true, ghost: this.meGhost });
      }
      list.sort((a, b) => a.y - b.y);

      // 어둠 (벽 너머는 안 보임). 유령과 관전자는 어둠 없음
      const fc = this.fogCtx;
      fc.setTransform(1, 0, 0, 1, 0, 0);
      fc.globalCompositeOperation = 'source-over';
      fc.clearRect(0, 0, this.fog.width, this.fog.height);
      fc.fillStyle = 'rgba(8,10,22,0.86)';
      fc.fillRect(0, 0, this.fog.width, this.fog.height);
      fc.globalCompositeOperation = 'destination-out';
      fc.setTransform(z, 0, 0, z, -camX * z, -camY * z);
      const poly = this._visionPolygon(me.x, me.y - 10, R);
      const g = fc.createRadialGradient(me.x, me.y - 10, R * 0.55, me.x, me.y - 10, R);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      fc.fillStyle = g;
      fc.beginPath();
      fc.moveTo(poly[0], poly[1]);
      for (let i = 2; i < poly.length; i += 2) fc.lineTo(poly[i], poly[i + 1]);
      fc.closePath();
      fc.fill();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (!seeAll) ctx.drawImage(this.fog, 0, 0);

      // 벽은 어둠 위에 그려서 맵 모양은 항상 보이게
      ctx.setTransform(z, 0, 0, z, -camX * z, -camY * z);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (M.grid[y][x] !== 2) continue;
          ctx.fillStyle = '#3d4256';
          ctx.fillRect(x * T, y * T, T + 0.5, T + 0.5);
          const below = y + 1 < M.ROWS && M.grid[y + 1][x] === 1;
          const above = y > 0 && M.grid[y - 1][x] === 2;
          if (!above) { ctx.fillStyle = '#5d6480'; ctx.fillRect(x * T, y * T, T + 0.5, 8); }
          if (below) { ctx.fillStyle = '#2c3042'; ctx.fillRect(x * T, y * T + T - 10, T + 0.5, 10); }
        }
      }
      // 시야 안의 유닛 (벽 위에 그려야 머리가 안 가려짐)
      list.forEach((u, i) => {
        if (u.body) { this._drawBody(ctx, u.body, t); return; }
        Avatar.drawUnit(ctx, u.info, u.x, u.y + M.PLAYER_RADIUS * 0.6, {
          t: t + (u.me ? 0 : i * 0.37), moving: !!u.m, dir: u.d || 1, me: u.me,
          alpha: u.ghost ? 0.45 : null,
          nameBg: u.mate ? 'rgba(229,72,77,0.92)' : null,
        });
      });

      // 방해: 고치는 곳 표시 + 화살표 (살아 있는 사람)
      ctx.setTransform(z, 0, 0, z, -camX * z, -camY * z);
      if (this.sabotage && !this.meGhost && this.role !== 'spectator') {
        const P = M.POINTS[this.sabotage.type];
        const pulse = 0.5 + Math.sin(t * 6) * 0.5;
        ctx.strokeStyle = `rgba(255,90,95,${0.5 + pulse * 0.5})`; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.arc(P.x, P.y - 12, 34 + pulse * 8, 0, Math.PI * 2); ctx.stroke();
        if (Math.hypot(P.x - me.x, P.y - me.y) > R * 0.8 && this.role === 'crew') this._arrow(ctx, me, P, 'rgba(255,90,95,0.95)', 104);
      }

      // 내 미션 위치 표시 (어둠 위에 보여서 찾아가기 쉬움). 통신 방해 중에는 크루원에게 안 보임
      const comms = this._commsDown();
      for (const tk of this.tasks.values()) {
        if (tk.done || comms) continue;
        const bob = Math.sin(t * 5) * 3;
        ctx.fillStyle = '#ffc53d';
        ctx.beginPath(); ctx.arc(tk.x, tk.y - 62 + bob, 12, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.moveTo(tk.x - 5, tk.y - 53 + bob); ctx.lineTo(tk.x + 5, tk.y - 53 + bob); ctx.lineTo(tk.x, tk.y - 46 + bob); ctx.fill();
        ctx.fillStyle = '#2b2100'; ctx.font = '900 16px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('!', tk.x, tk.y - 61 + bob);
      }
      // 가장 가까운 남은 미션 쪽 화살표
      const target = comms ? null : this._nearestOpenTask(Infinity);
      if (target && Math.hypot(target.x - me.x, target.y - me.y) > R * 0.8) this._arrow(ctx, me, target, 'rgba(255,197,61,0.95)', 78);

      // 관전 중 표시
      if (this.role === 'spectator') {
        ctx.strokeStyle = 'rgba(255,255,255,0.7)'; ctx.lineWidth = 2; ctx.setLineDash([6, 6]);
        ctx.beginPath(); ctx.arc(me.x, me.y - 10, 22, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
      }

      // 조이스틱
      if (this.joy) {
        const j = this.joy, d = this.dpr;
        ctx.setTransform(d, 0, 0, d, 0, 0);
        ctx.fillStyle = 'rgba(255,255,255,0.12)';
        ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(j.bx, j.by, 56, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.beginPath(); ctx.arc(j.kx, j.ky, 26, 0, Math.PI * 2); ctx.fill();
      }
    }
  }

  Game.prototype._arrow = function (ctx, from, to, color, radius) {
    const a = Math.atan2(to.y - from.y, to.x - from.x);
    const ax = from.x + Math.cos(a) * radius, ay = from.y - 24 + Math.sin(a) * radius;
    ctx.save();
    ctx.translate(ax, ay); ctx.rotate(a);
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(20,10,0,0.6)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, -12); ctx.lineTo(-3, 0); ctx.lineTo(-8, 12); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  };

  window.Game = Game;
})();
