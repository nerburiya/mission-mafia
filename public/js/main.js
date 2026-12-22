/*
 * 화면 전환과 서버 통신
 */
(function () {
  const $ = (id) => document.getElementById(id);

  // 저장소는 막혀 있을 수 있으니 항상 try/catch
  const store = {
    get(k, s) { try { return (s ? sessionStorage : localStorage).getItem(k); } catch (e) { return null; } },
    set(k, v, s) { try { (s ? sessionStorage : localStorage).setItem(k, v); } catch (e) { /* 무시 */ } },
    del(k, s) { try { (s ? sessionStorage : localStorage).removeItem(k); } catch (e) { /* 무시 */ } },
  };

  // 탭마다 고유 번호 (폰 화면이 꺼졌다 켜져도 같은 자리로 돌아오기 위함)
  let clientId = store.get('mm_client', true);
  if (!clientId) { clientId = Math.random().toString(36).slice(2) + Date.now().toString(36); store.set('mm_client', clientId, true); }

  const state = {
    you: null,
    code: store.get('mm_code', true),
    room: null,
    avatar: store.get('mm_avatar'),
    look: store.get('mm_look') || 'badge',
    screen: 'home',
    tasks: [],
    near: null,
    modalTask: null,
    startedAt: 0,
    doneShown: false,
  };

  // ───────── 화면 전환 ─────────
  function show(name) {
    state.screen = name;
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === name));
    if (name !== 'game') game.stop();
    if (name === 'home') startPreview();
  }

  let toastTimer;
  function toast(msg) {
    const el = $('toast');
    el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  // ───────── 캐릭터 만들기 ─────────
  const maker = new Avatar.AvatarMaker($('editor'), (url, look) => {
    state.avatar = url; state.look = look;
    if (url) { store.set('mm_avatar', url); store.set('mm_look', look); }
  });
  maker.look = state.look;
  document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.look === state.look));

  $('file').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      await maker.loadFile(f);
      $('editControls').hidden = false;
      $('zoom').value = 1;
    } catch (err) {
      toast('그림을 열 수 없어요. 다른 그림을 골라 주세요.');
    }
    e.target.value = '';
  });
  document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('on', x === b));
    if (b.dataset.look === 'sticker' && !$('removeBg').checked) { $('removeBg').checked = true; $('tolRow').hidden = false; maker.removeBg = true; }
    maker.setLook(b.dataset.look);
  }));
  $('zoom').addEventListener('input', (e) => maker.setZoom(parseFloat(e.target.value)));
  $('removeBg').addEventListener('change', (e) => { $('tolRow').hidden = !e.target.checked; maker.setRemoveBg(e.target.checked); });
  $('tol').addEventListener('input', (e) => maker.setTolerance(parseInt(e.target.value, 10)));

  // 미리보기: 내 캐릭터가 제자리걸음
  let previewOn = false;
  function startPreview() {
    if (previewOn) return;
    previewOn = true;
    const c = $('preview'), ctx = c.getContext('2d');
    const loop = (ts) => {
      if (state.screen !== 'home') { previewOn = false; return; }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const t = ts / 1000;
      const moving = Math.floor(t / 2) % 2 === 0;
      Avatar.drawUnit(ctx, { name: $('name').value || '나', img: state.avatar, look: state.look, color: '#3e63dd' },
        w / 2, h - 14, { t, moving, dir: Math.floor(t / 4) % 2 ? -1 : 1, me: true, scale: 1.05 });
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // 저장된 이름/코드 채우기
  $('name').value = store.get('mm_name') || '';
  const urlRoom = new URLSearchParams(location.search).get('room');
  if (urlRoom) $('code').value = urlRoom.toUpperCase().slice(0, 4);
  $('code').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ''); });

  // ───────── 서버 연결 ─────────
  const socket = io({ transports: ['websocket', 'polling'] });

  const game = new Game($('gameCanvas'), {
    send: (m) => socket.volatile.emit('move', m),
    onRoomChange: (name) => { $('hudPlace').textContent = '📍 ' + name; },
    onNear: (task) => onNear(task),
  });
  const mafia = Mafia.init({ socket, game, state, $, toast, closeMission, renderTasks });

  function profile() {
    const name = $('name').value.trim();
    store.set('mm_name', name);
    return { clientId, name, img: state.avatar, look: state.look };
  }

  function validName() {
    if (!$('name').value.trim()) { $('homeError').textContent = '이름을 먼저 적어 주세요.'; $('name').focus(); return false; }
    return true;
  }

  $('createBtn').addEventListener('click', () => {
    $('homeError').textContent = '';
    if (!validName()) return;
    const password = prompt('선생님 비밀번호를 입력하세요');
    if (password === null) return;
    socket.emit('createRoom', { ...profile(), password }, (res) => {
      if (!res.ok) { $('homeError').textContent = res.error; return; }
      if (!res.missions) toast('서버에 우리 반 퀴즈(class-missions.txt)가 없어요. Render Secret Files를 확인하세요.');
      // 선생님 기기에만 저장됨. 서버 퀴즈가 바뀌면 예전에 저장한 미션 대신 새 퀴즈를 씀
      if (res.missions && res.missions !== store.get('mm_class')) {
        store.set('mm_class', res.missions);
        store.del('mm_missions');
      }
    });
  });

  function join() {
    $('homeError').textContent = '';
    if (!validName()) return;
    const code = $('code').value.trim().toUpperCase();
    if (code.length !== 4) { $('homeError').textContent = '방 코드 4글자를 적어 주세요.'; return; }
    socket.emit('joinRoom', { ...profile(), code }, (res) => { if (!res.ok) $('homeError').textContent = res.error; });
  }
  $('joinBtn').addEventListener('click', join);
  $('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

  socket.on('connect', () => {
    $('connOverlay').hidden = true;
    // 새로고침했거나 연결이 끊겼다 돌아오면 같은 방으로 자동 입장
    if (state.code) {
      socket.emit('joinRoom', { ...profile(), code: state.code }, (res) => {
        if (!res.ok) { state.code = null; store.del('mm_code', true); show('home'); }
      });
    }
  });
  socket.on('disconnect', () => { if (state.code) $('connOverlay').hidden = false; });

  // 그림은 처음 한 번만 받아 두고, 그 뒤 방 소식에는 여기서 채워 넣음
  const imgs = new Map();
  socket.on('img', ({ id, img }) => imgs.set(id, img));

  socket.on('joined', ({ you, room }) => {
    room.players.forEach((p) => imgs.set(p.id, p.img));
    state.you = you;
    state.code = room.code;
    store.set('mm_code', room.code, true);
    renderLobby(room);
    if (room.state === 'lobby') show('lobby');
  });

  socket.on('room', (room) => {
    room.players.forEach((p) => { p.img = imgs.get(p.id) || null; });
    state.room = room;
    game.setPlayers(room.players);
    if (state.screen === 'lobby') renderLobby(room);
    $('hudRoom').textContent = `${room.code} · ${room.players.filter((p) => p.online).length}명`;
    $('toLobbyBtn').hidden = room.hostId !== state.you;
    $('closeRoomBtn').hidden = room.ownerId !== state.you;
  });
  socket.on('closed', () => {
    store.del('mm_code', true);
    toast('선생님이 방을 닫았어요');
    setTimeout(() => { location.href = location.pathname; }, 1500);
  });

  socket.on('started', (full) => {
    const fresh = state.screen !== 'game';
    show('game');
    if (fresh) {
      state.startedAt = performance.now();
      state.doneShown = false;
      pendingDone = null;
      closeMission();
      $('doneOverlay').hidden = true;
      $('taskPanel').hidden = true;
      $('moveHint').classList.remove('hide');
      setTimeout(() => $('moveHint').classList.add('hide'), 5000);
    }
    if (state.room) game.setPlayers(state.room.players);
    game.setStations(full.stations);
    game.start(state.you, full);
    mafia.onStarted(fresh, full);
    keepScreenOn();
  });
  socket.on('startError', (msg) => toast(msg));
  socket.on('tasks', (list) => {
    state.tasks = list;
    game.setTasks(list);
    renderTasks();
    // 말하기 창을 열어 둔 채로 선생님이 확인하면 닫고, 다시 하라고 하면 처음 화면으로
    const open = state.modalTask;
    const t = open && open.type === 'speak' && open.pending && list.find((x) => x.mid === open.mid);
    if (t && t.done) closeMission();
    else if (t && !t.pending) openMission(t);
  });
  socket.on('progress', ({ done, total }) => {
    const pct = total ? Math.round((done / total) * 100) : 0;
    $('progFill').style.width = pct + '%';
    $('progText').textContent = `우리 반 미션 ${pct}%  (${done}/${total})`;
  });
  let pendingDone = null;
  function showDone() {
    if (!pendingDone || state.screen !== 'game') return;
    const { total, players } = pendingDone;
    pendingDone = null;
    $('doneText').textContent = `${players}명이 함께 추억 미션 ${total}개를 모두 해냈어요!`;
    $('doneLobby').hidden = !(state.room && state.room.hostId === state.you);
    $('doneOverlay').hidden = false;
    confetti();
  }
  socket.on('allDone', (info) => {
    if (state.doneShown) return;
    state.doneShown = true;
    pendingDone = info;
    // 마지막 미션을 푼 친구가 '정답' 화면을 볼 수 있게 미션 창을 닫은 뒤에 축하
    if (state.modalTask) setTimeout(() => { closeMission(); }, 4000);
    else showDone();
  });
  socket.on('s', (snap) => { if (state.screen === 'game') game.applySnapshot(snap); });
  socket.on('correct', (pos) => game.correct(pos));
  socket.on('lobby', () => {
    pendingDone = null;
    closeMission();
    mafia.reset();
    $('doneOverlay').hidden = true;
    state.tasks = []; game.setTasks([]); game.setStations([]);
    show('lobby');
    if (state.room) renderLobby(state.room);
  });

  // ───────── 대기실 ─────────
  function renderLobby(room) {
    state.room = room;
    $('roomCode').textContent = room.code;
    $('lobbyCount').textContent = room.players.length;
    const isHost = room.hostId === state.you;
    $('hostControls').hidden = !isHost;
    if (isHost) { updateMissionBtn(); mafia.renderSettings(); }
    $('waitText').hidden = isHost;
    const grid = $('playerGrid');
    grid.innerHTML = '';
    room.players.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'player-card' + (p.id === state.you ? ' me' : '') + (p.online ? '' : ' off');
      if (p.id === room.hostId) {
        const crown = document.createElement('span'); crown.className = 'crown'; crown.textContent = '👑'; card.appendChild(crown);
      }
      const c = document.createElement('canvas');
      card.appendChild(c);
      const nm = document.createElement('div'); nm.className = 'pname'; nm.textContent = p.name; card.appendChild(nm);
      grid.appendChild(card);
      drawCard(c, p);
    });
  }

  function drawCard(c, p) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = 76 * dpr; c.height = 76 * dpr;
    const ctx = c.getContext('2d');
    const paint = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, 76, 76);
      Avatar.drawUnit(ctx, p, 38, 70, { t: 0, showName: false, scale: 0.92 });
    };
    paint();
    // 그림이 늦게 불러와지면 다시 그리기
    if (p.img && !Avatar.getImage(p.img)) setTimeout(paint, 150);
  }

  $('startBtn').addEventListener('click', () => {
    const text = missionsText();
    const { missions } = Missions.parseMissions(text);
    if (!missions.length) { toast('미션이 없어요. 미션 만들기에서 적어 주세요.'); return; }
    socket.emit('startGame', { missionsText: text, perPlayer: perPlayer(), settings: mafia.getSettings() });
  });
  $('addBotBtn').addEventListener('click', () => socket.emit('addBot'));
  $('removeBotsBtn').addEventListener('click', () => socket.emit('removeBots'));
  $('toLobbyBtn').addEventListener('click', () => socket.emit('backToLobby'));
  $('closeRoomBtn').addEventListener('click', () => {
    if (confirm('방을 닫을까요? 모든 학생이 처음 화면으로 나가요.')) socket.emit('closeRoom');
  });
  $('leaveBtn').addEventListener('click', () => {
    store.del('mm_code', true);
    location.href = location.pathname;
  });
  $('shareBtn').addEventListener('click', async () => {
    const link = `${location.origin}${location.pathname}?room=${state.code}`;
    try {
      if (navigator.share) await navigator.share({ title: '미션 마피아', text: `방 코드 ${state.code}`, url: link });
      else { await navigator.clipboard.writeText(link); toast('링크를 복사했어요'); }
    } catch (e) { /* 취소 */ }
  });


  // ───────── 미션 만들기 (선생님 기기에 저장) ─────────
  function defaultMissions() { return store.get('mm_class') || Missions.EXAMPLE; }
  function missionsText() { return store.get('mm_missions') || defaultMissions(); }
  function perPlayer() { return Math.max(1, Math.min(10, parseInt(store.get('mm_per') || '4', 10) || 4)); }
  function updateMissionBtn() {
    const n = Missions.parseMissions(missionsText()).missions.length;
    $('missionEditBtn').textContent = `📝 미션 만들기 (${n}개 · 한 사람당 ${Math.min(perPlayer(), n)}개)`;
  }

  const ROOM_NAME = Object.fromEntries(GameMap.rooms.map((r) => [r.id, r.name]));
  ROOM_NAME.any = '아무데나';
  ROOM_NAME.hidden = '🔍 숨김';

  function renderEditorPreview() {
    const { missions, errors } = Missions.parseMissions($('edText').value);
    const per = Math.max(1, Math.min(10, parseInt($('edPer').value, 10) || 1));
    $('edSummary').innerHTML = '';
    const sum = document.createElement('span');
    sum.textContent = `미션 ${missions.length}개 · 한 사람당 ${Math.min(per, missions.length)}개씩 받아요`;
    $('edSummary').appendChild(sum);
    if (errors.length) {
      const b = document.createElement('span'); b.className = 'bad';
      b.textContent = ` · 고칠 줄 ${errors.length}개`;
      $('edSummary').appendChild(b);
    }
    const box = $('edPreview');
    box.innerHTML = '';
    const items = [
      ...errors.map((e) => ({ line: e.line, err: e.message })),
      ...missions.map((m) => ({ line: m.line, m })),
    ].sort((a, b) => a.line - b.line);
    items.forEach((it) => {
      const d = document.createElement('div');
      d.className = 'ed-item' + (it.err ? ' err' : '');
      const meta = document.createElement('div'); meta.className = 'meta';
      if (it.err) {
        meta.textContent = `${it.line}번째 줄`;
        d.appendChild(meta);
        d.appendChild(document.createTextNode(it.err));
      } else {
        const m = it.m;
        meta.textContent = `${it.line}번째 줄 · ${ROOM_NAME[m.room]} · ${Missions.TYPE_LABEL[m.type]}`;
        d.appendChild(meta);
        d.appendChild(document.createTextNode(m.question));
        const ans = document.createElement('div'); ans.className = 'ans';
        if (m.type === 'choice') ans.textContent = '보기: ' + m.choices.map((c, i) => (m.answers.includes(i) ? `✔${c}` : c)).join(' / ');
        else if (m.type === 'text') ans.textContent = '정답: ' + m.answers.join(' / ');
        else if (m.type === 'photo') ans.textContent = '사진을 찍어 보내면 선생님이 확인 버튼을 눌러 완료';
        else if (m.type === 'speak') ans.textContent = '다 들리게 말하면 선생님이 듣고 확인 버튼을 눌러 완료';
        else ans.textContent = '하고 나서 "다 했어요"를 누르면 완료';
        if (m.after) ans.textContent += `   💬 ${m.after}`;
        d.appendChild(ans);
      }
      box.appendChild(d);
    });
  }

  $('missionEditBtn').addEventListener('click', () => {
    $('edText').value = missionsText();
    $('edPer').value = perPlayer();
    show('editor');
    renderEditorPreview();
  });
  $('edText').addEventListener('input', renderEditorPreview);
  $('edPer').addEventListener('input', renderEditorPreview);
  $('edReset').addEventListener('click', () => {
    if (!confirmReset()) return;
    $('edText').value = defaultMissions();
    renderEditorPreview();
  });
  let resetArmed = 0;
  function confirmReset() {
    // 실수로 지우지 않게 두 번 누르기
    if (Date.now() - resetArmed < 3000) return true;
    resetArmed = Date.now();
    toast('한 번 더 누르면 예시로 바뀌어요');
    return false;
  }
  function saveEditor() {
    store.set('mm_missions', $('edText').value);
    store.set('mm_per', String(Math.max(1, Math.min(10, parseInt($('edPer').value, 10) || 4))));
  }
  $('edSave').addEventListener('click', () => { saveEditor(); show('lobby'); if (state.room) renderLobby(state.room); toast('미션을 저장했어요'); });
  $('edBack').addEventListener('click', () => { saveEditor(); show('lobby'); if (state.room) renderLobby(state.room); });

  // ───────── 게임 중 미션 ─────────
  const TYPE_LABEL = Missions.TYPE_LABEL;

  function renderTasks() {
    const done = state.tasks.filter((t) => t.done).length;
    $('taskChip').textContent = state.tasks.length
      ? `📋 내 미션 ${done}/${state.tasks.length}` + (done === state.tasks.length ? ' 완료!' : '')
      : '📋 정보';
    const panel = $('taskList');
    panel.innerHTML = '';
    if (mafia.commsDown()) {
      const n = document.createElement('div'); n.className = 'comms-note';
      n.textContent = '📡 통신 방해 중이라 미션 목록이 안 보여요';
      panel.appendChild(n);
      return;
    }
    state.tasks.forEach((t) => {
      const row = document.createElement('div');
      row.className = 'task-item' + (t.done ? ' done' : '');
      const st = document.createElement('span'); st.className = 'st'; st.textContent = t.done ? '✅' : t.pending ? '⏳' : '⬜';
      const tx = document.createElement('span'); tx.textContent = t.roomName + ' ';
      const sm = document.createElement('small'); sm.textContent = TYPE_LABEL[t.type] + (t.fake ? ' · 가짜' : '');
      tx.appendChild(sm);
      row.appendChild(st); row.appendChild(tx);
      panel.appendChild(row);
    });
  }
  $('taskChip').addEventListener('click', () => { $('taskPanel').hidden = !$('taskPanel').hidden; });

  function onNear(task) {
    state.near = task;
    $('missionBtn').hidden = !task || !!state.modalTask;
    // 도착하면 자동으로 미션 창 (게임 시작 직후, 회의·알림 중에는 제외)
    if (task && !state.modalTask && !mafia.isBusy() && performance.now() - state.startedAt > 1500) openMission(task);
  }
  $('missionBtn').addEventListener('click', () => { if (state.near && !mafia.isBusy()) openMission(state.near); });

  let actionTimer = null;
  function openMission(task) {
    state.modalTask = task;
    game.setPaused(true);
    $('missionBtn').hidden = true;
    $('taskPanel').hidden = true;
    $('mmPlace').textContent = '📍 ' + task.roomName;
    $('mmType').textContent = TYPE_LABEL[task.type] + (task.fake ? ' · 가짜 미션' : '');
    $('mmType').className = 'tag tag-type ' + task.type;
    $('mmQuestion').textContent = task.question;
    $('mmResult').textContent = ''; $('mmResult').className = 'mm-result';
    const body = $('mmBody');
    body.innerHTML = '';
    clearInterval(actionTimer);

    if (task.type === 'choice') {
      task.choices.forEach((c) => {
        const b = document.createElement('button');
        b.className = 'choice-btn'; b.textContent = c.text;
        b.addEventListener('click', () => submit(task, c.i, b));
        body.appendChild(b);
      });
    } else if (task.type === 'text') {
      const inp = document.createElement('input');
      inp.className = 'mm-input'; inp.type = 'text'; inp.placeholder = '정답을 적어요'; inp.maxLength = 60;
      inp.autocomplete = 'off';
      const b = document.createElement('button');
      b.className = 'btn btn-primary wide'; b.textContent = '정답 확인';
      const go = () => { if (inp.value.trim()) submit(task, inp.value, null); };
      b.addEventListener('click', go);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      body.appendChild(inp); body.appendChild(b);
      setTimeout(() => inp.focus(), 250);
    } else if (task.type === 'speak') {
      if (task.pending) {
        const w = document.createElement('div'); w.className = 'mm-wait';
        w.textContent = '📣 지금 교실에 다 들리게 말해요! 선생님이 듣고 확인하면 완료돼요.';
        body.appendChild(w);
      } else {
        const b = document.createElement('button');
        b.className = 'btn btn-primary wide'; b.textContent = '🙋 선생님, 지금 말할게요!';
        b.addEventListener('click', () => {
          b.disabled = true;
          socket.emit('photo', { mid: task.mid }, (res) => {
            if (state.modalTask !== task) return;
            if (res && res.ok) { openMission({ ...task, pending: true }); return; }
            b.disabled = false;
            $('mmResult').className = 'mm-result no'; $('mmResult').textContent = (res && res.error) || '다시 해 보세요.';
          });
        });
        body.appendChild(b);
      }
    } else if (task.type === 'photo') {
      if (task.pending) {
        const w = document.createElement('div'); w.className = 'mm-wait';
        w.textContent = '📨 사진을 보냈어요. 선생님이 확인하면 완료돼요!';
        body.appendChild(w);
      } else {
        const file = document.createElement('input');
        file.type = 'file'; file.accept = 'image/*'; file.capture = 'environment'; file.hidden = true;
        const b = document.createElement('button');
        b.className = 'btn btn-primary wide'; b.textContent = '📷 사진 찍어서 선생님께 보내기';
        b.addEventListener('click', () => file.click());
        file.addEventListener('change', async () => {
          if (!file.files[0]) return;
          b.disabled = true; b.textContent = '보내는 중…';
          try {
            sendPhoto(task, await shrinkPhoto(file.files[0]));
          } catch (e) {
            b.disabled = false; b.textContent = '📷 다시 찍기';
            $('mmResult').className = 'mm-result no'; $('mmResult').textContent = '사진을 열 수 없어요. 다시 찍어 주세요.';
          }
        });
        body.appendChild(file); body.appendChild(b);
      }
    } else {
      const b = document.createElement('button');
      b.className = 'btn btn-primary wide';
      let left = 5;
      b.disabled = true; b.textContent = `다 했어요! (${left})`;
      actionTimer = setInterval(() => {
        left -= 1;
        if (left <= 0) { clearInterval(actionTimer); b.disabled = false; b.textContent = '다 했어요!'; }
        else b.textContent = `다 했어요! (${left})`;
      }, 1000);
      b.addEventListener('click', () => submit(task, 'done', null));
      body.appendChild(b);
    }
    $('missionModal').hidden = false;
  }

  function closeMission() {
    clearInterval(actionTimer);
    state.modalTask = null;
    $('missionModal').hidden = true;
    game.setPaused(false);
    $('missionBtn').hidden = !state.near || !!(state.tasks.find((t) => t.mid === state.near.mid) || {}).done;
    showDone();
  }
  $('mmClose').addEventListener('click', closeMission);

  let busy = false;
  function submit(task, answer, btn) {
    if (busy) return;
    busy = true;
    socket.emit('submit', { mid: task.mid, answer }, (res) => {
      busy = false;
      const result = $('mmResult');
      if (!res || !res.ok) {
        result.className = 'mm-result no';
        result.textContent = (res && res.error) || '다시 해 보세요.';
        return;
      }
      if (res.correct) {
        if (btn) btn.classList.add('right');
        $('mmBody').querySelectorAll('button, input').forEach((el) => { el.disabled = true; });
        result.className = 'mm-result ok';
        result.textContent = res.fake ? '가짜 미션 완료 🤫 (반 진행률은 그대로예요)'
          : task.type === 'action' ? '미션 완료! 👏' : '정답이에요! 🎉';
        if (res.after) {
          const a = document.createElement('div'); a.className = 'mm-after'; a.textContent = '💬 ' + res.after;
          result.appendChild(a);
        }
        const ok = document.createElement('button');
        ok.className = 'btn btn-primary wide'; ok.textContent = '확인';
        ok.addEventListener('click', closeMission);
        result.appendChild(ok);
        state.near = null;
      } else {
        if (btn) { btn.classList.add('wrong'); btn.disabled = true; }
        result.className = 'mm-result no';
        result.textContent = '아쉬워요, 다시 생각해 봐요!';
        const sheet = $('sheet');
        sheet.classList.remove('shake'); void sheet.offsetWidth; sheet.classList.add('shake');
        const inp = $('mmBody').querySelector('input');
        if (inp) { inp.select(); }
      }
    });
  }

  // 폰 사진은 몇 MB라서 긴 쪽 800px JPEG로 줄여서 보냄
  async function shrinkPhoto(blob) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 800 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.7);
  }

  function sendPhoto(task, img) {
    socket.emit('photo', { mid: task.mid, img }, (res) => {
      const result = $('mmResult');
      if (!res || !res.ok) {
        result.className = 'mm-result no';
        result.textContent = (res && res.error) || '다시 해 보세요.';
        $('mmBody').querySelectorAll('button').forEach((el) => { el.disabled = false; el.textContent = '📷 다시 찍기'; });
        return;
      }
      $('mmBody').innerHTML = '';
      const pic = document.createElement('img'); pic.className = 'mm-photo'; pic.src = img;
      $('mmBody').appendChild(pic);
      result.className = 'mm-result ok';
      result.textContent = '📨 보냈어요! 선생님이 확인하면 완료돼요.';
      const ok = document.createElement('button');
      ok.className = 'btn btn-primary wide'; ok.textContent = '확인';
      ok.addEventListener('click', closeMission);
      result.appendChild(ok);
      state.near = null;
    });
  }

  // ───────── 선생님: 인증 사진·말하기 확인 ─────────
  let reviews = [];
  function renderReview() {
    const r = reviews[0];
    $('reviewPanel').hidden = !r;
    if (!r) return;
    $('rvTitle').textContent = (r.img ? `📷 ${r.name}의 인증 사진` : `📣 ${r.name}의 말하기`) + (reviews.length > 1 ? `  (대기 ${reviews.length}개)` : '');
    $('rvImg').hidden = !r.img;
    if (r.img) $('rvImg').src = r.img;
    $('rvQ').textContent = r.question;
  }
  socket.on('reviews', (list) => { reviews = list; renderReview(); });
  const review = (ok) => {
    const r = reviews[0];
    if (!r) return;
    socket.emit('review', { id: r.id, ok });
    if (ok && r.img) { // 확인한 사진은 노트북 '다운로드' 폴더에 저장
      const a = document.createElement('a');
      a.href = r.img;
      a.download = `${r.name}_${r.question.slice(0, 20)}_${new Date().toTimeString().slice(0, 8)}.jpg`.replace(/[\\/:*?"<>|]/g, '');
      a.click();
    }
    reviews.shift(); renderReview(); // 서버 목록이 오기 전에 바로 다음 사진
  };
  $('rvOk').addEventListener('click', () => review(true));
  $('rvNo').addEventListener('click', () => review(false));

  function confetti() {
    const box = $('confetti');
    box.innerHTML = '';
    const colors = ['#ffc53d', '#e5484d', '#3e63dd', '#30a46c', '#8e4ec6', '#f76b15'];
    for (let i = 0; i < 80; i++) {
      const c = document.createElement('i');
      c.style.left = Math.random() * 100 + '%';
      c.style.background = colors[i % colors.length];
      c.style.animationDuration = 2.2 + Math.random() * 2.5 + 's';
      c.style.animationDelay = Math.random() * 1.2 + 's';
      c.style.transform = `rotate(${Math.random() * 360}deg)`;
      box.appendChild(c);
    }
  }
  $('doneClose').addEventListener('click', () => { $('doneOverlay').hidden = true; });
  $('doneLobby').addEventListener('click', () => socket.emit('backToLobby'));

  // 게임 중 화면 꺼짐 방지 (https 주소에서만 동작)
  let wakeLock = null;
  async function keepScreenOn() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      }
    } catch (e) { /* 지원 안 함 */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.screen === 'game') keepScreenOn();
  });

  // 주소 끝에 ?debug 를 붙이면 개발자 도구에서 게임 상태를 볼 수 있음 (테스트용)
  if (new URLSearchParams(location.search).has('debug')) window.__mm = { game, state };

  if (state.code) show('lobby'); else show('home');
})();
