/*
 * 미션 마피아 게임 서버
 * - 방 만들기 / 방 코드로 입장 / 재접속
 * - 캐릭터 이미지 전달, 위치 동기화 (초당 15번)
 * - 미션: 장소 배치, 학생별 미션 나눠 주기, 정답 확인(정답은 서버에만 있음), 반 전체 진행률
 * - 임포스터 모드: 역할(본인에게만 알림), 얼리기, 방해(정전/통신), 신고·비상 회의, 채팅, 투표, 승패
 * - 테스트용 봇
 */
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const GameMap = require('./public/shared/map.js');
const Missions = require('./public/shared/missions.js');

const PORT = process.env.PORT || 3000;
const T = GameMap.TILE;
// 방 만들기 비밀번호와 우리 반 퀴즈(정답 포함)는 저장소(GitHub)에 넣지 않음
//   ROOM_PASSWORD : 환경 변수. 없으면 아무나 방을 만들 수 있음
//   class-missions.txt : Render Secret File(/etc/secrets) 또는 이 폴더에 둠. 학생 폰으로는 안 감
const ROOM_PASSWORD = process.env.ROOM_PASSWORD || '';
const CLASS_MISSIONS = (() => {
  for (const dir of ['/etc/secrets', __dirname]) {
    try { return fs.readFileSync(path.join(dir, 'class-missions.txt'), 'utf8'); } catch (e) { /* 다음 곳 */ }
  }
  return '';
})();
const MAX_PLAYERS = 30;          // 한 방 최대 인원
const MAX_IMAGE_CHARS = 200000;  // 캐릭터 이미지 최대 크기 (약 150KB)
const MAX_PHOTO_CHARS = 400000;  // 인증 사진 최대 크기 (약 300KB). 폰에서 줄여서 보냄
const TICK_MS = 1000 / 15;       // 위치를 보내는 간격
const REJOIN_GRACE_MS = 90000;   // 폰 화면이 꺼져도 90초 안에 돌아오면 자리 유지
const MISSION_RANGE = T * 2.6;   // 미션 장소에서 이 거리 안에서만 답을 받음
const SUBMIT_COOLDOWN_MS = 1200; // 틀렸을 때 다시 낼 수 있는 간격
const SLACK = T * 1.0;           // 통신 지연을 생각한 거리 여유

// 임포스터 모드 시간 (밀리초). MM_FAST=1 로 실행하면 테스트용으로 10배 빨라짐
const SPEED = process.env.MM_FAST ? 0.1 : 1;
const FIRST_FREEZE_MS = 15000 * SPEED;   // 시작하고 처음 얼리기까지
const FIRST_SABOTAGE_MS = 20000 * SPEED; // 시작하고 처음 방해까지
const SABOTAGE_COOLDOWN_MS = 35000 * SPEED;
const SABOTAGE_MAX_MS = 60000;           // 아무도 안 고치면 저절로 끝남
const EMERGENCY_WAIT_MS = 15000 * SPEED; // 시작/회의 직후에는 비상 버튼 잠김
const RESULT_SHOW_MS = 6500 * SPEED;     // 투표 결과 보여주는 시간
const CHAT_GAP_MS = 700;

const COLORS = ['#e5484d', '#3e63dd', '#30a46c', '#f76b15', '#8e4ec6', '#12a594',
  '#d6409f', '#ffc53d', '#0090ff', '#86a3b8', '#a18072', '#46a758'];

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.send('ok'));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

/** rooms: code -> room */
const rooms = new Map();

// ───────── 공통 ─────────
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

function cleanLook(look) {
  return look === 'sticker' ? 'sticker' : 'badge';
}

function cleanSettings(s) {
  s = s || {};
  const pick = (v, list, d) => (list.includes(Number(v)) ? Number(v) : d);
  return {
    impostors: pick(s.impostors, [0, 1, 2, 3, 4, 5], 0),
    freezeCd: pick(s.freezeCd, [15, 25, 40], 25),
    meetingSec: pick(s.meetingSec, [60, 90, 120], 90),
    spectate: !!s.spectate,
  };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const inGame = (room) => room.state !== 'lobby';
const canAct = (room) => room.state === 'playing';
const mafia = (room) => room.mode === 'mafia';

function pickColor(room) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[room.players.size % COLORS.length];
}

function publicPlayer(p) {
  return { id: p.id, name: p.name, img: p.img, look: p.look, color: p.color, bot: !!p.bot, online: p.online };
}

function lobbyInfo(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    ownerId: room.ownerId,
    state: room.state,
    players: [...room.players.values()].map(publicPlayer),
  };
}

// 그림은 용량이 커서 뺌: 들어올 때 'joined'로 모두의 그림을 한 번 받고, 그 뒤 새 그림은 'img'로 하나씩 받음
function broadcastLobby(room) {
  const info = lobbyInfo(room);
  info.players.forEach((p) => { delete p.img; });
  io.to(room.code).emit('room', info);
}

function emitTo(p, ev, data) {
  if (p && p.socketId && p.online) io.to(p.socketId).emit(ev, data);
}

function placeAtSpawn(room) {
  const list = [...room.players.values()];
  const pts = GameMap.spawnPoints(list.length);
  list.forEach((p, i) => {
    p.x = pts[i].x; p.y = pts[i].y; p.dir = 1; p.moving = false;
  });
}

function chooseNewHost(room) {
  const next = [...room.players.values()].find((p) => p.online && !p.bot);
  room.hostId = next ? next.id : null;
}

function resetRoleState(p) {
  p.role = 'crew';
  p.alive = true;
  p.emergencyLeft = 1;
  p.freezeReadyAt = 0;
  p.secrets = [];
  p.visited = new Set();
  p.stayMs = 0;
  p.tasks = [];
}

function removePlayer(room, id) {
  room.players.delete(id);
  if (room.hostId === id) chooseNewHost(room);
  const humans = [...room.players.values()].filter((p) => !p.bot);
  if (humans.length === 0) {
    if (room.meeting && room.meeting.timer) clearTimeout(room.meeting.timer);
    rooms.delete(room.code);
    return;
  }
  broadcastLobby(room);
  if (inGame(room)) {
    broadcastProgress(room);
    if (room.state === 'meeting') maybeEndVoting(room);
  }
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
  resetRoleState(p);
  room.players.set(p.id, p);
  if (inGame(room)) {
    // 게임 중에 들어오면 크루원으로 참여
    const sp = GameMap.spawnPoints(1)[0];
    p.x = sp.x; p.y = sp.y;
    if (room.missions && !p.bot && room.state !== 'finished') assignTasks(room, p);
  }
  return p;
}

function snapshot(room, full) {
  const list = [];
  for (const p of room.players.values()) {
    if (p.role === 'spectator') continue; // 관전하는 선생님은 안 보임
    const g = p.alive ? 0 : 1;
    list.push(full
      ? { id: p.id, x: Math.round(p.x), y: Math.round(p.y), d: p.dir, m: p.moving ? 1 : 0, g }
      : [p.id, Math.round(p.x), Math.round(p.y), p.dir, p.moving ? 1 : 0, g]);
  }
  return full ? { t: Date.now(), players: list } : { t: Date.now(), p: list };
}

// ───────── 미션 ─────────
const RESERVED = Object.values(GameMap.POINTS).map((pt) => ({ x: Math.floor(pt.x / T), y: Math.floor(pt.y / T) }));

// 히든 미션을 숨기는 곳: 복도 끝과 방 구석 (칸 위치). 게임마다 이 중 하나를 고름
const HIDE_SPOTS = [[48, 18], [5, 18], [3, 33], [48, 33], [48, 3], [3, 3], [29, 33], [20, 33]];
const HIDDEN_FIND_RANGE = T * 1.2; // 이만큼 가까이 밟아야 찾음
const isHidden = (m) => m.room === 'hidden';

// 방 안쪽(벽에서 한 칸 떨어진) 칸 중에서 미션 장소 고르기
function placeStations(missionList) {
  const used = [];
  const cafe = GameMap.rooms.find((r) => r.spawn);
  const spots = shuffle(HIDE_SPOTS.slice());
  for (const m of missionList) {
    if (isHidden(m)) {
      const [x, y] = spots.length ? spots.pop() : HIDE_SPOTS[0];
      m.x = x * T + T / 2;
      m.y = y * T + T / 2;
      continue;
    }
    const r = GameMap.rooms.find((x) => x.id === m.room);
    const cands = [];
    for (let y = r.y + 1; y < r.y + r.h - 1; y++) {
      for (let x = r.x + 1; x < r.x + r.w - 1; x++) {
        // 시작 위치(급식실 가운데)와 비상 버튼·고치는 곳과는 떨어뜨리기
        if (r === cafe && Math.abs(x + 0.5 - (r.x + r.w / 2)) < 3.5 && Math.abs(y + 0.5 - (r.y + r.h / 2)) < 2.5) continue;
        if (RESERVED.some((q) => Math.max(Math.abs(q.x - x), Math.abs(q.y - y)) < 2)) continue;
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
  missions.forEach((m) => { if (m.room !== 'any' && !isHidden(m)) count[m.room]++; });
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
    if (!p.bot && p.role !== 'spectator') assignTasks(room, p);
  }
  return true;
}

// 학생마다 미션 나눠 주기: 여러 방을 돌아다니게, 모든 미션이 고르게 쓰이게
function assignTasks(room, p) {
  const list = [...room.missions.values()].filter((m) => !isHidden(m));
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
      mid: m.id, room: m.room, roomName: r ? r.name : '🔍 히든', type: m.type, question: m.question,
      choices: t.order ? t.order.map((i) => ({ i, text: m.choices[i] })) : null,
      x: m.x, y: m.y, done: t.done, pending: !!t.pending, fake: p.role === 'impostor',
    };
  });
}

// 미션 완료 처리 (정답 맞힘, 또는 선생님이 인증·말하기 확인)
function completeTask(room, p, task) {
  task.done = true;
  task.pending = false;
  emitTo(p, 'tasks', publicTasks(room, p));
  if (task.hidden) return io.to(room.code).emit('notice', `🔍 ${p.name}이(가) 히든 퀴즈를 풀었어요!`);
  if (p.role === 'impostor') secretEvent(room, p, 'fake', 1);
  else broadcastProgress(room);
}

// 선생님(방장)에게 확인 기다리는 인증 사진·말하기 목록 보내기
function sendReviews(room) {
  const list = [...(room.reviews || new Map()).values()].map(({ id, name, question, img }) => ({ id, name, question, img }));
  emitTo(room.players.get(room.hostId), 'reviews', list);
}

function publicStations(room) {
  if (!room.missions) return [];
  return [...room.missions.values()].filter((m) => !isHidden(m)).map((m) => ({ id: m.id, room: m.room, type: m.type, x: m.x, y: m.y }));
}

// 진행률은 크루원(사람) 미션만 셈. 임포스터의 가짜 미션은 빼고
function progress(room) {
  let done = 0, total = 0;
  for (const p of room.players.values()) {
    if (p.bot || p.role !== 'crew') continue;
    const tasks = p.tasks.filter((t) => !t.hidden);
    total += tasks.length;
    done += tasks.filter((t) => t.done).length;
  }
  return { done, total };
}

function humansCount(room) {
  return [...room.players.values()].filter((p) => !p.bot && p.role !== 'spectator').length;
}

function broadcastProgress(room) {
  const pr = progress(room);
  io.to(room.code).emit('progress', pr);
  if (mafia(room)) {
    if (room.state === 'playing') checkWin(room);
    return;
  }
  if (room.state === 'playing' && pr.total > 0 && pr.done >= pr.total) room.state = 'finished';
  if (room.state === 'finished') io.to(room.code).emit('allDone', { total: pr.total, players: humansCount(room) });
}

// ───────── 역할 ─────────
const SECRET_POOL = {
  action: [
    { kind: 'freeze', goal: 1, text: '친구 1명 얼리기' },
    { kind: 'freeze', goal: 2, text: '친구 2명 얼리기', minCrew: 6 },
  ],
  sabotage: [
    { kind: 'lights', goal: 1, text: '정전 일으키기' },
    { kind: 'comms', goal: 1, text: '통신 방해 일으키기' },
  ],
  sneaky: [
    { kind: 'fake', goal: 2, text: '가짜 미션 2개 하기 (들키지 않게!)' },
    { kind: 'stay', goal: 15, text: '{room}에 모두 합쳐 15초 머물기' },
    { kind: 'visit', goal: 4, text: '서로 다른 방 4곳 들르기' },
    { kind: 'novote', goal: 1, text: '회의에서 표를 한 번도 받지 않기 (끝까지)' },
  ],
};

function makeSecrets(crewCount) {
  const out = [];
  for (const group of Object.values(SECRET_POOL)) {
    const options = group.filter((s) => !s.minCrew || crewCount >= s.minCrew);
    const s = { ...options[Math.floor(Math.random() * options.length)], progress: 0, done: false, failed: false };
    if (s.kind === 'stay') {
      const r = GameMap.rooms.filter((x) => !x.spawn)[Math.floor(Math.random() * (GameMap.rooms.length - 1))];
      s.room = r.id;
      s.text = s.text.replace('{room}', r.name);
    }
    out.push(s);
  }
  return out;
}

function publicSecrets(p) {
  return (p.secrets || []).map((s) => ({ text: s.text, progress: Math.min(s.progress, s.goal), goal: s.goal, done: s.done, failed: s.failed, kind: s.kind }));
}

function secretEvent(room, p, kind, amount, absolute) {
  if (!p || p.role !== 'impostor') return;
  let changed = false;
  for (const s of p.secrets) {
    if (s.kind !== kind || s.done || s.failed) continue;
    const before = s.progress;
    s.progress = absolute ? amount : s.progress + amount;
    if (s.kind !== 'novote' && s.progress >= s.goal) s.done = true;
    if (s.progress !== before || s.done) changed = true;
  }
  if (changed) emitTo(p, 'secrets', publicSecrets(p));
}

function assignRoles(room, settings) {
  const players = [...room.players.values()];
  players.forEach(resetRoleState);
  const host = room.players.get(room.hostId);
  if (settings.spectate && host) host.role = 'spectator';
  const participants = players.filter((p) => p.role !== 'spectator');
  const candidates = participants.filter((p) => !p.bot);
  const maxK = Math.max(0, Math.floor((participants.length - 1) / 2));
  const k = Math.min(settings.impostors, maxK, candidates.length);
  shuffle(candidates).slice(0, k).forEach((p) => { p.role = 'impostor'; });
  room.mode = k > 0 ? 'mafia' : 'coop';
  const crewCount = participants.length - k;
  players.filter((p) => p.role === 'impostor').forEach((p) => { p.secrets = makeSecrets(crewCount); });
  if (k < settings.impostors) {
    return k === 0
      ? `인원이 적어서 임포스터 없이 협동 모드로 시작했어요. (봇을 넣으면 테스트할 수 있어요)`
      : `인원이 적어서 임포스터를 ${k}명으로 정했어요.`;
  }
  return null;
}

function roleInfo(room, p) {
  const mates = p.role === 'impostor'
    ? [...room.players.values()].filter((x) => x.role === 'impostor' && x.id !== p.id).map((x) => x.id)
    : [];
  return { role: p.role, mates, mode: room.mode, impostors: room.impostorCount, settings: room.settings };
}

function cooldowns(room, p) {
  const now = Date.now();
  return {
    freeze: Math.max(0, p.freezeReadyAt - now),
    sabotage: room.sabotage ? -1 : Math.max(0, room.sabReadyAt - now),
  };
}

function sendCooldowns(room) {
  for (const p of room.players.values()) if (p.role === 'impostor') emitTo(p, 'cool', cooldowns(room, p));
}

// 한 사람에게 보내는 비밀 정보 (역할, 내 미션, 비밀 임무)
function sendPrivate(room, p) {
  emitTo(p, 'role', roleInfo(room, p));
  emitTo(p, 'tasks', publicTasks(room, p));
  if (p.role === 'impostor') {
    emitTo(p, 'secrets', publicSecrets(p));
    emitTo(p, 'cool', cooldowns(room, p));
  }
}

function publicBodies(room) {
  return [...room.bodies.values()].map((b) => ({ id: b.id, x: Math.round(b.x), y: Math.round(b.y) }));
}

function publicSabotage(room) {
  const s = room.sabotage;
  if (!s) return null;
  const pt = GameMap.POINTS[s.type];
  return { type: s.type, x: pt.x, y: pt.y, roomName: pt.name, left: Math.max(0, s.endsAt - Date.now()) };
}

function startPayload(room) {
  return {
    ...snapshot(room, true),
    stations: publicStations(room),
    bodies: publicBodies(room),
    sabotage: publicSabotage(room),
    mode: room.mode,
  };
}

// ───────── 승패 ─────────
function aliveCount(room, role) {
  return [...room.players.values()].filter((p) => p.alive && p.role === role).length;
}

function checkWin(room) {
  if (!mafia(room) || room.state === 'lobby' || room.state === 'finished') return false;
  const imp = aliveCount(room, 'impostor');
  const crew = aliveCount(room, 'crew');
  const pr = progress(room);
  if (imp === 0) return gameOver(room, 'crew', 'ejected');
  if (pr.total > 0 && pr.done >= pr.total) return gameOver(room, 'crew', 'tasks');
  if (imp >= crew) return gameOver(room, 'impostor', 'outnumber');
  return false;
}

function gameOver(room, winner, reason) {
  room.state = 'finished';
  if (room.meeting && room.meeting.timer) clearTimeout(room.meeting.timer);
  room.meeting = null;
  room.sabotage = null;
  const impostors = [...room.players.values()].filter((p) => p.role === 'impostor');
  impostors.forEach((p) => p.secrets.forEach((s) => {
    if (s.kind === 'novote' && !s.failed) { s.done = true; s.progress = 1; }
  }));
  room.over = {
    winner, reason,
    roles: [...room.players.values()].filter((p) => p.role !== 'spectator').map((p) => ({ id: p.id, role: p.role, alive: p.alive })),
    impostors: impostors.map((p) => ({ id: p.id, name: p.name, secrets: publicSecrets(p) })),
  };
  io.to(room.code).emit('sabotage', null);
  io.to(room.code).emit('gameOver', room.over);
  return true;
}

// ───────── 회의 ─────────
function aliveVoters(room) {
  return [...room.players.values()].filter((p) => p.alive && !p.bot && p.role !== 'spectator');
}

function publicMeeting(room) {
  const m = room.meeting;
  return {
    reason: m.reason, byName: m.byName, bodyName: m.bodyName,
    left: Math.max(0, m.endsAt - Date.now()),
    voted: [...m.votes.keys()],
    players: [...room.players.values()].filter((p) => p.role !== 'spectator').map((p) => ({ id: p.id, alive: p.alive })),
  };
}

function startMeeting(room, reason, by, body) {
  room.state = 'meeting';
  if (room.sabotage) { room.sabotage = null; io.to(room.code).emit('sabotage', null); }
  const bodyPlayer = body ? room.players.get(body.id) : null;
  const ms = room.settings.meetingSec * 1000;
  room.meeting = {
    reason, byName: by.name, bodyName: bodyPlayer ? bodyPlayer.name : (body ? '친구' : null),
    endsAt: Date.now() + ms, votes: new Map(), chat: [],
  };
  room.meeting.timer = setTimeout(() => endMeeting(room), ms);
  for (const p of room.players.values()) p.moving = false;
  io.to(room.code).emit('meeting', publicMeeting(room));
}

function maybeEndVoting(room) {
  if (room.state !== 'meeting' || !room.meeting) return;
  const voters = aliveVoters(room);
  if (voters.length && voters.every((p) => room.meeting.votes.has(p.id))) endMeeting(room);
}

function endMeeting(room) {
  const m = room.meeting;
  if (!m || room.state !== 'meeting') return;
  clearTimeout(m.timer);
  const tally = new Map();
  for (const target of m.votes.values()) tally.set(target, (tally.get(target) || 0) + 1);
  let max = 0, top = [];
  for (const [target, n] of tally) {
    if (n > max) { max = n; top = [target]; } else if (n === max) top.push(target);
  }
  const ejectedId = top.length === 1 && top[0] !== 'skip' ? top[0] : null;
  const ejected = ejectedId ? room.players.get(ejectedId) : null;
  if (ejected) { ejected.alive = false; ejected.moving = false; }
  // 표를 받은 임포스터는 '표 안 받기' 비밀 임무 실패
  for (const target of tally.keys()) {
    const p = room.players.get(target);
    if (p && p.role === 'impostor') {
      let changed = false;
      p.secrets.forEach((s) => { if (s.kind === 'novote' && !s.failed) { s.failed = true; changed = true; } });
      if (changed) emitTo(p, 'secrets', publicSecrets(p));
    }
  }
  room.state = 'result';
  const result = {
    votes: [...m.votes].map(([voter, target]) => ({ voter, target })),
    ejected: ejected ? ejected.id : null,
    ejectedName: ejected ? ejected.name : null,
    wasImpostor: ejected ? ejected.role === 'impostor' : null,
    tie: top.length > 1,
    impostorsLeft: aliveCount(room, 'impostor'),
  };
  m.result = result;
  io.to(room.code).emit('meetingResult', result);
  setTimeout(() => {
    if (room.state !== 'result') return;
    if (checkWin(room)) return;
    resumeAfterMeeting(room);
  }, RESULT_SHOW_MS);
}

function resumeAfterMeeting(room) {
  const now = Date.now();
  room.state = 'playing';
  room.meeting = null;
  room.bodies.clear();
  placeAtSpawn(room);
  room.meetingReadyAt = now + EMERGENCY_WAIT_MS;
  room.sabReadyAt = now + SABOTAGE_COOLDOWN_MS;
  for (const p of room.players.values()) {
    if (p.role === 'impostor') p.freezeReadyAt = now + room.settings.freezeCd * 1000 * SPEED;
  }
  io.to(room.code).emit('resume', startPayload(room));
  sendCooldowns(room);
}

function sendChatHistory(room, p) {
  if (!room.meeting) return;
  const seeGhosts = !p.alive || p.role === 'spectator';
  emitTo(p, 'chatHistory', room.meeting.chat.filter((c) => !c.ghost || seeGhosts));
}

// ───────── 방해 ─────────
function endSabotage(room, byName) {
  if (!room.sabotage) return;
  room.sabotage = null;
  room.sabReadyAt = Date.now() + SABOTAGE_COOLDOWN_MS;
  io.to(room.code).emit('sabotage', null);
  if (byName) io.to(room.code).emit('notice', `${byName}이(가) 고쳤어요!`);
  sendCooldowns(room);
}

// ───────── 입장 ─────────
function attach(socket, room, player, sameImg) {
  socket.data.code = room.code;
  socket.data.playerId = player.id;
  socket.join(room.code);
  socket.emit('joined', { you: player.id, room: lobbyInfo(room), map: 'school' });
  if (player.img && !sameImg) socket.to(room.code).emit('img', { id: player.id, img: player.img });
  broadcastLobby(room);
  if (!inGame(room)) return;
  socket.emit('started', startPayload(room));
  sendPrivate(room, player);
  if (room.state === 'meeting') { socket.emit('meeting', publicMeeting(room)); sendChatHistory(room, player); }
  if (room.state === 'result' && room.meeting) socket.emit('meetingResult', room.meeting.result);
  if (room.state === 'finished' && mafia(room) && room.over) socket.emit('gameOver', room.over);
  if (player.id === room.hostId) sendReviews(room);
  broadcastProgress(room);
}

io.on('connection', (socket) => {
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    const p = room && room.players.get(socket.data.playerId);
    return { room, p };
  };

  socket.on('createRoom', (data, ack) => {
    if (typeof ack !== 'function') return;
    // ponytail: 4자리라 마음먹고 계속 넣어 보면 뚫림. 필요하면 틀린 횟수 제한 추가
    if (ROOM_PASSWORD && String((data && data.password) || '') !== ROOM_PASSWORD) return ack({ ok: false, error: '비밀번호가 틀렸어요.' });
    const clientId = String((data && data.clientId) || socket.id).slice(0, 40);
    const code = makeCode();
    const room = {
      code, hostId: clientId, ownerId: clientId, state: 'lobby', players: new Map(), botCount: 0,
      mode: 'coop', settings: cleanSettings(), bodies: new Map(), sabotage: null, meeting: null,
    };
    rooms.set(code, room);
    const p = addPlayer(room, socket, { clientId, name: data && data.name, img: data && data.img, look: data && data.look });
    ack({ ok: true, missions: CLASS_MISSIONS });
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
      const sameImg = !img || img === existing.img;
      if (img) { existing.img = img; existing.look = cleanLook(data.look); }
      // 방을 만든 선생님이 돌아오면 방장 자리를 되찾음 (그동안 학생이 사진을 확인하지 않게)
      if (!room.hostId || existing.id === room.ownerId) room.hostId = existing.id;
      ack({ ok: true, rejoined: true });
      return attach(socket, room, existing, sameImg);
    }

    if (room.players.size >= MAX_PLAYERS) return ack({ ok: false, error: `방이 꽉 찼어요 (최대 ${MAX_PLAYERS}명).` });
    const p = addPlayer(room, socket, { clientId, name: data.name, img: data.img, look: data.look });
    ack({ ok: true });
    attach(socket, room, p);
  });

  socket.on('startGame', (data) => {
    const { room } = ctx();
    if (!room || room.hostId !== socket.data.playerId || room.state !== 'lobby') return;
    const settings = cleanSettings(data && data.settings);
    const note = assignRoles(room, settings);
    room.settings = settings;
    room.impostorCount = [...room.players.values()].filter((p) => p.role === 'impostor').length;
    const text = String((data && data.missionsText) || '').slice(0, 30000);
    if (!setupMissions(room, text, data && data.perPlayer)) {
      socket.emit('startError', '미션이 하나도 없어요. 미션 만들기에서 미션을 적어 주세요.');
      return;
    }
    const now = Date.now();
    room.state = 'playing';
    room.bodies = new Map();
    room.sabotage = null;
    room.meeting = null;
    room.over = null;
    room.reviews = new Map();
    room.sabReadyAt = now + FIRST_SABOTAGE_MS;
    room.meetingReadyAt = now + EMERGENCY_WAIT_MS;
    for (const p of room.players.values()) if (p.role === 'impostor') p.freezeReadyAt = now + FIRST_FREEZE_MS;
    placeAtSpawn(room);
    broadcastLobby(room);
    io.to(room.code).emit('started', startPayload(room));
    for (const p of room.players.values()) sendPrivate(room, p);
    if (note) socket.emit('notice', note);
    broadcastProgress(room);
  });

  socket.on('submit', (data, ack) => {
    if (typeof ack !== 'function') return;
    const { room, p } = ctx();
    if (!room || !p || !room.missions || !(room.state === 'playing' || room.state === 'finished')) {
      return ack({ ok: false, error: '지금은 미션을 할 수 없어요.' });
    }
    const task = p.tasks.find((t) => t.mid === String(data && data.mid));
    if (!task) return ack({ ok: false, error: '내 미션이 아니에요.' });
    if (task.done) return ack({ ok: true, correct: true, already: true });
    const m = room.missions.get(task.mid);
    if (dist(p, m) > MISSION_RANGE) return ack({ ok: false, error: '미션 장소에 가까이 가서 풀어 주세요.' });
    const now = Date.now();
    if (now - (p.lastSubmit || 0) < SUBMIT_COOLDOWN_MS) return ack({ ok: false, error: '잠깐만 기다렸다가 다시 해 보세요.' });
    p.lastSubmit = now;
    if (!Missions.checkAnswer(m, data.answer)) return ack({ ok: true, correct: false });
    ack({ ok: true, correct: true, after: m.after, fake: p.role === 'impostor' });
    completeTask(room, p, task);
  });

  // ── 인증·말하기 미션: 사진을 보내거나 말하겠다고 알리면, 선생님이 교실에서 보고 듣고 확인
  socket.on('photo', (data, ack) => {
    if (typeof ack !== 'function') return;
    const { room, p } = ctx();
    if (!room || !p || !room.missions || !room.reviews || !(room.state === 'playing' || room.state === 'finished')) {
      return ack({ ok: false, error: '지금은 미션을 할 수 없어요.' });
    }
    const task = p.tasks.find((t) => t.mid === String(data && data.mid));
    if (!task) return ack({ ok: false, error: '내 미션이 아니에요.' });
    const m = room.missions.get(task.mid);
    const speak = m.type === 'speak';
    if (m.type !== 'photo' && !speak) return ack({ ok: false, error: '인증 미션이 아니에요.' });
    if (task.done) return ack({ ok: false, error: '이미 끝난 미션이에요.' });
    if (task.pending) return ack({ ok: false, error: '선생님이 확인하는 중이에요.' });
    if (dist(p, m) > MISSION_RANGE) return ack({ ok: false, error: '미션 장소에 가까이 가서 보내 주세요.' });
    const img = speak ? null : data.img;
    if (!speak && (typeof img !== 'string' || img.length > MAX_PHOTO_CHARS || !/^data:image\/(jpeg|png|webp);base64,/.test(img))) {
      return ack({ ok: false, error: '사진을 보낼 수 없어요. 다시 찍어 주세요.' });
    }
    const host = room.players.get(room.hostId);
    if (!host || !host.online) return ack({ ok: false, error: '선생님이 접속해 있지 않아요.' });
    task.pending = true;
    const id = String((room.reviewSeq = (room.reviewSeq || 0) + 1));
    room.reviews.set(id, { id, pid: p.id, mid: task.mid, name: p.name, question: m.question, img });
    ack({ ok: true });
    emitTo(p, 'tasks', publicTasks(room, p));
    sendReviews(room);
  });

  socket.on('review', (data) => {
    const { room } = ctx();
    if (!room || room.hostId !== socket.data.playerId || !room.reviews || !room.missions) return;
    const r = room.reviews.get(String(data && data.id));
    if (!r) return;
    room.reviews.delete(r.id);
    const p = room.players.get(r.pid);
    const task = p && p.tasks.find((t) => t.mid === r.mid);
    if (task && !task.done) {
      if (data.ok) {
        completeTask(room, p, task);
        const after = room.missions.get(r.mid).after;
        emitTo(p, 'notice', '✅ 선생님이 확인했어요!' + (after ? ' ' + after : ''));
      } else {
        task.pending = false;
        emitTo(p, 'tasks', publicTasks(room, p));
        emitTo(p, 'notice', r.img ? '🔁 선생님이 다시 해 보래요. 미션 장소에서 다시 찍어 보내요.' : '🔁 조금 더 크게! 미션 장소에서 다시 말해요.');
      }
    }
    sendReviews(room);
  });

  // ── 임포스터: 얼리기
  socket.on('freeze', (data) => {
    const { room, p } = ctx();
    if (!room || !p || !canAct(room) || !mafia(room)) return;
    if (p.role !== 'impostor' || !p.alive) return;
    const now = Date.now();
    if (now < p.freezeReadyAt) return emitTo(p, 'cool', cooldowns(room, p));
    const target = room.players.get(String(data && data.target));
    if (!target || !target.alive || target.role !== 'crew') return;
    if (dist(p, target) > GameMap.FREEZE_RANGE + SLACK) return emitTo(p, 'notice', '조금 더 가까이 가야 해요.');
    target.alive = false;
    target.moving = false;
    room.bodies.set(target.id, { id: target.id, x: target.x, y: target.y });
    p.freezeReadyAt = now + room.settings.freezeCd * 1000 * SPEED;
    emitTo(p, 'cool', cooldowns(room, p));
    emitTo(target, 'frozen', {});
    io.to(room.code).emit('bodies', publicBodies(room));
    secretEvent(room, p, 'freeze', 1);
    checkWin(room);
  });

  // ── 임포스터: 방해
  socket.on('sabotage', (data) => {
    const { room, p } = ctx();
    if (!room || !p || !canAct(room) || !mafia(room)) return;
    if (p.role !== 'impostor' || !p.alive) return;
    const type = data && data.type;
    if (!['lights', 'comms'].includes(type)) return;
    if (room.sabotage || Date.now() < room.sabReadyAt) return emitTo(p, 'cool', cooldowns(room, p));
    room.sabotage = { type, endsAt: Date.now() + SABOTAGE_MAX_MS };
    io.to(room.code).emit('sabotage', publicSabotage(room));
    secretEvent(room, p, type, 1);
    sendCooldowns(room);
  });

  // ── 고치기 (살아 있는 누구나)
  socket.on('fix', () => {
    const { room, p } = ctx();
    if (!room || !p || !canAct(room) || !room.sabotage || !p.alive || p.role === 'spectator') return;
    const pt = GameMap.POINTS[room.sabotage.type];
    if (dist(p, pt) > GameMap.USE_RANGE + SLACK) return emitTo(p, 'notice', '고치는 곳에 더 가까이 가 주세요.');
    endSabotage(room, p.name);
  });

  // ── 신고
  socket.on('report', (data) => {
    const { room, p } = ctx();
    if (!room || !p || !canAct(room) || !mafia(room) || !p.alive || p.role === 'spectator') return;
    const body = room.bodies.get(String(data && data.body));
    if (!body) return;
    if (dist(p, body) > GameMap.REPORT_RANGE + SLACK) return emitTo(p, 'notice', '조금 더 가까이 가야 해요.');
    startMeeting(room, 'report', p, body);
  });

  // ── 비상 회의
  socket.on('emergency', () => {
    const { room, p } = ctx();
    if (!room || !p || !canAct(room) || !mafia(room) || !p.alive || p.role === 'spectator') return;
    if (p.emergencyLeft <= 0) return emitTo(p, 'notice', '비상 회의는 한 번만 열 수 있어요.');
    const wait = room.meetingReadyAt - Date.now();
    if (wait > 0) return emitTo(p, 'notice', `${Math.ceil(wait / 1000)}초 뒤에 누를 수 있어요.`);
    if (dist(p, GameMap.POINTS.emergency) > GameMap.USE_RANGE + SLACK) return;
    p.emergencyLeft -= 1;
    startMeeting(room, 'emergency', p, null);
  });

  // ── 회의 채팅
  socket.on('chat', (text) => {
    const { room, p } = ctx();
    if (!room || !p || room.state !== 'meeting' || !room.meeting || p.role === 'spectator') return;
    const now = Date.now();
    if (now - (p.lastChat || 0) < CHAT_GAP_MS) return;
    const clean = String(text || '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) return;
    p.lastChat = now;
    const msg = { id: p.id, name: p.name, color: p.color, text: clean, ghost: !p.alive, t: now };
    room.meeting.chat.push(msg);
    if (room.meeting.chat.length > 300) room.meeting.chat.shift();
    if (p.alive) io.to(room.code).emit('chat', msg);
    else for (const q of room.players.values()) if (!q.alive || q.role === 'spectator') emitTo(q, 'chat', msg);
  });

  // ── 투표
  socket.on('vote', (target) => {
    const { room, p } = ctx();
    if (!room || !p || room.state !== 'meeting' || !room.meeting) return;
    if (!p.alive || p.bot || p.role === 'spectator' || room.meeting.votes.has(p.id)) return;
    const t = String(target);
    if (t !== 'skip') {
      const tp = room.players.get(t);
      if (!tp || !tp.alive || tp.role === 'spectator') return;
    }
    room.meeting.votes.set(p.id, t);
    io.to(room.code).emit('voted', { id: p.id });
    maybeEndVoting(room);
  });

  // 방을 만든 선생님만: 방 닫기 (모두 처음 화면으로)
  socket.on('closeRoom', () => {
    const { room } = ctx();
    if (!room || room.ownerId !== socket.data.playerId) return;
    if (room.meeting && room.meeting.timer) clearTimeout(room.meeting.timer);
    for (const p of room.players.values()) if (p.leaveTimer) clearTimeout(p.leaveTimer);
    rooms.delete(room.code);
    io.to(room.code).emit('closed');
    io.in(room.code).socketsLeave(room.code);
  });

  socket.on('backToLobby', () => {
    const { room } = ctx();
    if (!room || room.hostId !== socket.data.playerId) return;
    if (room.meeting && room.meeting.timer) clearTimeout(room.meeting.timer);
    room.state = 'lobby';
    room.missions = null;
    room.reviews = new Map();
    sendReviews(room);
    room.meeting = null;
    room.sabotage = null;
    room.bodies = new Map();
    room.mode = 'coop';
    for (const p of room.players.values()) resetRoleState(p);
    broadcastLobby(room);
    io.to(room.code).emit('lobby');
  });

  socket.on('addBot', () => {
    const { room } = ctx();
    if (!room || room.hostId !== socket.data.playerId) return;
    if (room.players.size >= MAX_PLAYERS) return;
    room.botCount += 1;
    const p = addPlayer(room, null, { clientId: `bot-${room.botCount}-${Date.now()}`, name: `봇${room.botCount}`, bot: true });
    if (!inGame(room)) { p.x = 0; p.y = 0; }
    broadcastLobby(room);
  });

  socket.on('removeBots', () => {
    const { room } = ctx();
    if (!room || room.hostId !== socket.data.playerId || inGame(room)) return;
    for (const p of [...room.players.values()]) if (p.bot) room.players.delete(p.id);
    broadcastLobby(room);
  });

  socket.on('move', (m) => {
    const { room, p } = ctx();
    if (!room || !p || !m || !(room.state === 'playing' || room.state === 'finished')) return;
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
    const { room, p } = ctx();
    if (!room || !p || p.socketId !== socket.id) return;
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
    const d = Math.hypot(dx, dy);
    if (d < 8) { p.target = null; p.moving = false; continue; }
    const step = GameMap.PLAYER_SPEED * 0.8 * dt;
    const next = GameMap.moveWithCollision(p.x, p.y, (dx / d) * step, (dy / d) * step, GameMap.PLAYER_RADIUS);
    if (Math.abs(next.x - p.x) + Math.abs(next.y - p.y) < step * 0.2) {
      p.stuck = (p.stuck || 0) + 1;
      if (p.stuck > 20) { p.target = null; p.stuck = 0; }
    } else p.stuck = 0;
    if (Math.abs(dx) > 1) p.dir = dx < 0 ? -1 : 1;
    p.x = next.x; p.y = next.y; p.moving = true;
  }
}

// 임포스터 비밀 임무 중 '머물기', '들르기' 확인
function updateSecrets(room, dt) {
  for (const p of room.players.values()) {
    if (p.role !== 'impostor' || !p.alive || !p.secrets.length) continue;
    const r = GameMap.roomAt(p.x, p.y);
    if (!r) continue;
    if (!p.visited.has(r.id)) {
      p.visited.add(r.id);
      secretEvent(room, p, 'visit', p.visited.size, true);
    }
    const stay = p.secrets.find((s) => s.kind === 'stay' && s.room === r.id && !s.done);
    if (stay) {
      p.stayMs += dt * 1000;
      const sec = Math.floor(p.stayMs / 1000);
      if (sec !== stay.progress) secretEvent(room, p, 'stay', sec, true);
    }
  }
}

// 히든 미션 자리를 밟은 사람에게만 그 미션을 줌
function findHidden(room) {
  if (room.state !== 'playing' || !room.missions) return;
  for (const m of room.missions.values()) {
    if (!isHidden(m)) continue;
    for (const p of room.players.values()) {
      if (p.bot || p.role === 'spectator' || !p.tasks || p.tasks.some((t) => t.mid === m.id)) continue;
      if (dist(p, m) > HIDDEN_FIND_RANGE) continue;
      p.tasks.push({ mid: m.id, done: false, hidden: true, order: m.type === 'choice' ? shuffle(m.choices.map((_, i) => i)) : null });
      emitTo(p, 'tasks', publicTasks(room, p));
      emitTo(p, 'notice', '🔍 히든 퀴즈를 찾았어요!');
    }
  }
}

let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = (now - last) / 1000;
  last = now;
  for (const room of rooms.values()) {
    if (!(room.state === 'playing' || room.state === 'finished')) continue;
    updateBots(room, dt);
    findHidden(room);
    if (room.state === 'playing' && mafia(room)) {
      updateSecrets(room, dt);
      if (room.sabotage && now > room.sabotage.endsAt) endSabotage(room, null);
    }
    io.to(room.code).volatile.emit('s', snapshot(room, false));
  }
}, TICK_MS);

server.listen(PORT, () => {
  console.log(`미션 마피아 서버 실행 중: http://localhost:${PORT}`);
});
