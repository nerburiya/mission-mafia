/*
 * 미션 마피아 게임 서버
 * - 방 만들기 / 방 코드로 입장 / 재접속
 * - 캐릭터 이미지 전달
 * - 위치 동기화 (초당 15번)
 * - 미션: 장소 배치, 학생별 미션 나눠 주기, 정답 확인(정답은 서버에만 있음), 반 전체 진행률
 * - 테스트용 봇
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const GameMap = require('./public/shared/map.js');
const Missions = require('./public/shared/missions.js');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 30;          // 한 방 최대 인원
const MAX_IMAGE_CHARS = 200000;  // 캐릭터 이미지 최대 크기 (약 150KB)
const TICK_MS = 1000 / 15;       // 위치를 보내는 간격
const REJOIN_GRACE_MS = 90000;   // 폰 화면이 꺼져도 90초 안에 돌아오면 자리 유지
const MISSION_RANGE = GameMap.TILE * 2.6; // 미션 장소에서 이 거리 안에서만 답을 받음
const SUBMIT_COOLDOWN_MS = 1200;          // 틀렸을 때 다시 낼 수 있는 간격
const COLORS = ['#e5484d', '#3e63dd', '#30a46c', '#f76b15', '#8e4ec6', '#12a594',
  '#d6409f', '#ffc53d', '#0090ff', '#86a3b8', '#a18072', '#46a758'];

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

/** rooms: code -> room */
const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 헷갈리는 I, O 제외
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  const s = String(name || '').replace(/[<>]/g, '').trim().slice(0, 10);
  return s || '이름없음';
}

function cleanImage(img) {
  if (typeof img !== 'string') return null;
  if (!img.startsWith('data:image/')) return null;
  if (img.length > MAX_IMAGE_CHARS) return null;
  return img;
}

function pickColor(room) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}

function cleanLook(look) {
  return look === 'sticker' ? 'sticker' : 'badge';
}

function publicPlayer(p) {
  return { id: p.id, name: p.name, img: p.img, look: p.look, color: p.color, bot: !!p.bot, online: p.online };
}

function lobbyInfo(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    state: room.state,
    players: [...room.players.values()].map(publicPlayer),
  };
}

function broadcastLobby(room) {
  io.to(room.code).emit('room', lobbyInfo(room));
}

function placeAtSpawn(room) {
  const pts = GameMap.spawnPoints(room.players.size);
  [...room.players.values()].forEach((p, i) => {
    p.x = pts[i].x; p.y = pts[i].y; p.dir = 1; p.moving = false;
  });
}

function chooseNewHost(room) {
  const next = [...room.players.values()].find((p) => p.online && !p.bot);
  room.hostId = next ? next.id : null;
}

function removePlayer(room, id) {
  room.players.delete(id);
  if (room.hostId === id) chooseNewHost(room);
  const humans = [...room.players.values()].filter((p) => !p.bot);
  if (humans.length === 0) {
    rooms.delete(room.code);
    return;
  }
  broadcastLobby(room);
  if (room.state !== 'lobby') broadcastProgress(room);
}

function addPlayer(room, socket, { clientId, name, img, look, bot }) {
  const p = {
    id: clientId,
    socketId: socket ? socket.id : null,
    name: cleanName(name),
    img: cleanImage(img),
    look: cleanLook(look),
    color: pickColor(room),
    bot: !!bot,
    online: true,
    x: 0, y: 0, dir: 1, moving: false,
    lastMove: 0,
  };
  room.players.set(p.id, p);
  p.tasks = [];
  if (room.state !== 'lobby') {
    const sp = GameMap.spawnPoints(1)[0];
    p.x = sp.x; p.y = sp.y;
    if (room.state === 'playing' && room.missions && !p.bot) assignTasks(room, p);
  }
  return p;
}

function attach(socket, room, player) {
  socket.data.code = room.code;
  socket.data.playerId = player.id;
  socket.join(room.code);
  socket.emit('joined', { you: player.id, room: lobbyInfo(room), map: 'school' });
  if (room.state !== 'lobby') {
    socket.emit('started', startPayload(room));
    socket.emit('tasks', publicTasks(room, player));
  }
  broadcastLobby(room);
  if (room.state !== 'lobby') broadcastProgress(room);
}

function snapshot(room, full) {
  const list = [];
  for (const p of room.players.values()) {
    list.push(full
      ? { id: p.id, x: Math.round(p.x), y: Math.round(p.y), d: p.dir, m: p.moving ? 1 : 0 }
      : [p.id, Math.round(p.x), Math.round(p.y), p.dir, p.moving ? 1 : 0]);
  }
  return full ? { t: Date.now(), players: list } : { t: Date.now(), p: list };
}


// ───────── 미션 ─────────
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 방 안쪽(벽에서 한 칸 떨어진) 칸 중에서 미션 장소 고르기
function placeStations(missionList) {
  const used = [];
  const T = GameMap.TILE;
  const cafe = GameMap.rooms.find((r) => r.spawn);
  for (const m of missionList) {
    const r = GameMap.rooms.find((x) => x.id === m.room);
    const cands = [];
    for (let y = r.y + 1; y < r.y + r.h - 1; y++) {
      for (let x = r.x + 1; x < r.x + r.w - 1; x++) {
        // 시작 위치(급식실 가운데)와는 떨어뜨리기
        if (r === cafe && Math.abs(x + 0.5 - (r.x + r.w / 2)) < 3.5 && Math.abs(y + 0.5 - (r.y + r.h / 2)) < 2.5) continue;
        cands.push({ x, y });
      }
    }
    shuffle(cands);
    let pick = null;
    for (const gap of [3, 2, 1]) {
      pick = cands.find((c) => used.every((u) => Math.max(Math.abs(u.x - c.x), Math.abs(u.y - c.y)) >= gap));
      if (pick) break;
    }
    if (!pick) pick = cands[0] || { x: r.x + 1, y: r.y + 1 };
    used.push(pick);
    m.x = pick.x * T + T / 2;
    m.y = pick.y * T + T / 2;
  }
}

function setupMissions(room, text, perPlayer) {
  const { missions } = Missions.parseMissions(text);
  if (!missions.length) return false;
  // '아무데나' 미션은 미션이 적은 방부터 채움
  const count = Object.fromEntries(GameMap.rooms.map((r) => [r.id, 0]));
  missions.forEach((m) => { if (m.room !== 'any') count[m.room]++; });
  shuffle(missions.filter((m) => m.room === 'any')).forEach((m) => {
    const min = Math.min(...Object.values(count));
    const choices = Object.keys(count).filter((k) => count[k] === min);
    m.room = choices[Math.floor(Math.random() * choices.length)];
    count[m.room]++;
  });
  placeStations(missions);
  room.missions = new Map(missions.map((m) => [m.id, m]));
  room.missionUse = new Map(missions.map((m) => [m.id, 0]));
  room.perPlayer = Math.max(1, Math.min(10, Math.round(Number(perPlayer) || 4), missions.length));
  for (const p of room.players.values()) {
    p.tasks = [];
    if (!p.bot) assignTasks(room, p);
  }
  return true;
}

// 학생마다 미션 나눠 주기: 여러 방을 돌아다니게, 모든 미션이 고르게 쓰이게
function assignTasks(room, p) {
  const list = [...room.missions.values()];
  const k = Math.min(room.perPlayer, list.length);
  const chosen = [];
  const usedRooms = new Set();
  for (let i = 0; i < k; i++) {
    const cands = list.filter((m) => !chosen.includes(m))
      .map((m) => ({ m, key: (usedRooms.has(m.room) ? 1000 : 0) + room.missionUse.get(m.id) * 10 + Math.random() }))
      .sort((a, b) => a.key - b.key);
    const m = cands[0].m;
    chosen.push(m);
    usedRooms.add(m.room);
    room.missionUse.set(m.id, room.missionUse.get(m.id) + 1);
  }
  p.tasks = chosen.map((m) => ({
    mid: m.id,
    done: false,
    order: m.type === 'choice' ? shuffle(m.choices.map((_, i) => i)) : null,
  }));
}

// 학생에게 보내는 미션 정보 (정답은 빼고)
function publicTasks(room, p) {
  if (!room.missions) return [];
  return (p.tasks || []).map((t) => {
    const m = room.missions.get(t.mid);
    const r = GameMap.rooms.find((x) => x.id === m.room);
    return {
      mid: m.id, room: m.room, roomName: r.name, type: m.type, question: m.question,
      choices: t.order ? t.order.map((i) => ({ i, text: m.choices[i] })) : null,
      x: m.x, y: m.y, done: t.done,
    };
  });
}

function publicStations(room) {
  if (!room.missions) return [];
  return [...room.missions.values()].map((m) => ({ id: m.id, room: m.room, type: m.type, x: m.x, y: m.y }));
}

function startPayload(room) {
  return { ...snapshot(room, true), stations: publicStations(room) };
}

function progress(room) {
  let done = 0, total = 0;
  for (const p of room.players.values()) {
    if (p.bot) continue;
    total += p.tasks.length;
    done += p.tasks.filter((t) => t.done).length;
  }
  return { done, total };
}

function broadcastProgress(room) {
  const pr = progress(room);
  io.to(room.code).emit('progress', pr);
  if (room.state === 'playing' && pr.total > 0 && pr.done >= pr.total) {
    room.state = 'finished';
    io.to(room.code).emit('allDone', { total: pr.total, players: [...room.players.values()].filter((p) => !p.bot).length });
  } else if (room.state === 'finished') {
    io.to(room.code).emit('allDone', { total: pr.total, players: [...room.players.values()].filter((p) => !p.bot).length });
  }
}

io.on('connection', (socket) => {
  socket.on('createRoom', (data, ack) => {
    if (typeof ack !== 'function') return;
    const clientId = String((data && data.clientId) || socket.id).slice(0, 40);
    const code = makeCode();
    const room = { code, hostId: clientId, state: 'lobby', players: new Map(), botCount: 0 };
    rooms.set(code, room);
    const p = addPlayer(room, socket, { clientId, name: data && data.name, img: data && data.img, look: data && data.look });
    ack({ ok: true });
    attach(socket, room, p);
  });

  socket.on('joinRoom', (data, ack) => {
    if (typeof ack !== 'function') return;
    const code = String((data && data.code) || '').toUpperCase().trim();
    const room = rooms.get(code);
    if (!room) return ack({ ok: false, error: '그런 방 코드가 없어요. 다시 확인해 주세요.' });
    const clientId = String((data && data.clientId) || socket.id).slice(0, 40);

    // 재접속: 같은 기기(clientId)가 다시 들어오면 자리 그대로
    const existing = room.players.get(clientId);
    if (existing && !existing.bot) {
      existing.socketId = socket.id;
      existing.online = true;
      if (existing.leaveTimer) { clearTimeout(existing.leaveTimer); existing.leaveTimer = null; }
      if (data.name) existing.name = cleanName(data.name);
      const img = cleanImage(data.img);
      if (img) { existing.img = img; existing.look = cleanLook(data.look); }
      if (!room.hostId) room.hostId = existing.id;
      ack({ ok: true, rejoined: true });
      return attach(socket, room, existing);
    }

    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: `방이 꽉 찼어요 (최대 ${MAX_PLAYERS}명).` });
    const p = addPlayer(room, socket, { clientId, name: data.name, img: data.img, look: data.look });
    ack({ ok: true });
    attach(socket, room, p);
  });

  socket.on('startGame', (data) => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    const text = String((data && data.missionsText) || '').slice(0, 30000);
    if (!setupMissions(room, text, data && data.perPlayer)) {
      socket.emit('startError', '미션이 하나도 없어요. 미션 만들기에서 미션을 적어 주세요.');
      return;
    }
    room.state = 'playing';
    placeAtSpawn(room);
    broadcastLobby(room);
    io.to(room.code).emit('started', startPayload(room));
    for (const p of room.players.values()) {
      if (p.socketId && p.online) io.to(p.socketId).emit('tasks', publicTasks(room, p));
    }
    broadcastProgress(room);
  });

  socket.on('submit', (data, ack) => {
    if (typeof ack !== 'function') return;
    const room = rooms.get(socket.data.code);
    if (!room || room.state === 'lobby' || !room.missions) return ack({ ok: false, error: '지금은 미션을 할 수 없어요.' });
    const p = room.players.get(socket.data.playerId);
    const task = p && p.tasks.find((t) => t.mid === String(data && data.mid));
    if (!task) return ack({ ok: false, error: '내 미션이 아니에요.' });
    if (task.done) return ack({ ok: true, correct: true, already: true });
    const m = room.missions.get(task.mid);
    if (Math.hypot(p.x - m.x, p.y - m.y) > MISSION_RANGE) return ack({ ok: false, error: '미션 장소에 가까이 가서 풀어 주세요.' });
    const now = Date.now();
    if (now - (p.lastSubmit || 0) < SUBMIT_COOLDOWN_MS) return ack({ ok: false, error: '잠깐만 기다렸다가 다시 해 보세요.' });
    p.lastSubmit = now;
    if (!Missions.checkAnswer(m, data.answer)) return ack({ ok: true, correct: false });
    task.done = true;
    ack({ ok: true, correct: true, after: m.after });
    socket.emit('tasks', publicTasks(room, p));
    broadcastProgress(room);
  });

  socket.on('backToLobby', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    room.state = 'lobby';
    room.missions = null;
    for (const p of room.players.values()) p.tasks = [];
    broadcastLobby(room);
    io.to(room.code).emit('lobby');
  });

  socket.on('addBot', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    if (room.players.size >= MAX_PLAYERS) return;
    room.botCount += 1;
    const p = addPlayer(room, null, { clientId: `bot-${room.botCount}-${Date.now()}`, name: `봇${room.botCount}`, bot: true });
    if (room.state === 'lobby') { p.x = 0; p.y = 0; }
    broadcastLobby(room);
  });

  socket.on('removeBots', () => {
    const room = rooms.get(socket.data.code);
    if (!room || room.hostId !== socket.data.playerId) return;
    for (const p of [...room.players.values()]) if (p.bot) room.players.delete(p.id);
    broadcastLobby(room);
  });

  socket.on('move', (m) => {
    const room = rooms.get(socket.data.code);
    if (!room || room.state === 'lobby' || !m) return;
    const p = room.players.get(socket.data.playerId);
    if (!p) return;
    const x = Number(m.x), y = Number(m.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    // 너무 멀리 순간이동하는 값은 무시 (간단한 치팅 방지)
    const now = Date.now();
    const dt = Math.min(1, (now - (p.lastMove || now - 100)) / 1000) + 0.15;
    const maxStep = GameMap.PLAYER_SPEED * dt * 1.5;
    if (Math.hypot(x - p.x, y - p.y) > maxStep || GameMap.circleHitsWall(x, y, GameMap.PLAYER_RADIUS - 2)) {
      socket.emit('correct', { x: Math.round(p.x), y: Math.round(p.y) }); // 서버 위치로 되돌림
      p.lastMove = now;
      return;
    }
    p.x = x; p.y = y; p.dir = m.d === -1 ? -1 : 1; p.moving = !!m.m; p.lastMove = now;
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.code);
    if (!room) return;
    const p = room.players.get(socket.data.playerId);
    if (!p || p.socketId !== socket.id) return;
    p.online = false;
    p.moving = false;
    if (room.hostId === p.id) chooseNewHost(room);
    broadcastLobby(room);
    p.leaveTimer = setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && r.players.get(p.id) === p && !p.online) removePlayer(r, p.id);
    }, REJOIN_GRACE_MS);
  });
});

// 봇: 맵 위 아무 곳이나 골라 걸어감
function updateBots(room, dt) {
  for (const p of room.players.values()) {
    if (!p.bot) continue;
    if (!p.target || Math.random() < 0.002) p.target = GameMap.randomFloorPoint();
    const dx = p.target.x - p.x, dy = p.target.y - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 8) { p.target = null; p.moving = false; continue; }
    const step = GameMap.PLAYER_SPEED * 0.8 * dt;
    const next = GameMap.moveWithCollision(p.x, p.y, (dx / dist) * step, (dy / dist) * step, GameMap.PLAYER_RADIUS);
    if (Math.abs(next.x - p.x) + Math.abs(next.y - p.y) < step * 0.2) {
      p.stuck = (p.stuck || 0) + 1;
      if (p.stuck > 20) { p.target = null; p.stuck = 0; }
    } else p.stuck = 0;
    if (Math.abs(dx) > 1) p.dir = dx < 0 ? -1 : 1;
    p.x = next.x; p.y = next.y; p.moving = true;
  }
}

let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = (now - last) / 1000;
  last = now;
  for (const room of rooms.values()) {
    if (room.state === 'lobby') continue;
    updateBots(room, dt);
    io.to(room.code).volatile.emit('s', snapshot(room, false));
  }
}, TICK_MS);

server.listen(PORT, () => {
  console.log(`미션 마피아 서버 실행 중: http://localhost:${PORT}`);
});
