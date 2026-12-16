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
  });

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
    socket.emit('createRoom', profile(), (res) => { if (!res.ok) $('homeError').textContent = res.error; });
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

  socket.on('joined', ({ you, room }) => {
    state.you = you;
    state.code = room.code;
    store.set('mm_code', room.code, true);
    renderLobby(room);
    if (room.state === 'lobby') show('lobby');
  });

  socket.on('room', (room) => {
    state.room = room;
    game.setPlayers(room.players);
    if (state.screen === 'lobby') renderLobby(room);
    $('hudRoom').textContent = `${room.code} · ${room.players.filter((p) => p.online).length}명`;
    $('toLobbyBtn').hidden = room.hostId !== state.you;
  });

  socket.on('started', (full) => {
    show('game');
    $('moveHint').classList.remove('hide');
    setTimeout(() => $('moveHint').classList.add('hide'), 4000);
    if (state.room) game.setPlayers(state.room.players);
    game.start(state.you, full);
    keepScreenOn();
  });
  socket.on('s', (snap) => { if (state.screen === 'game') game.applySnapshot(snap); });
  socket.on('correct', (pos) => game.correct(pos));
  socket.on('lobby', () => { show('lobby'); if (state.room) renderLobby(state.room); });

  // ───────── 대기실 ─────────
  function renderLobby(room) {
    state.room = room;
    $('roomCode').textContent = room.code;
    $('lobbyCount').textContent = room.players.length;
    const isHost = room.hostId === state.you;
    $('hostControls').hidden = !isHost;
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

  $('startBtn').addEventListener('click', () => socket.emit('startGame'));
  $('addBotBtn').addEventListener('click', () => socket.emit('addBot'));
  $('removeBotsBtn').addEventListener('click', () => socket.emit('removeBots'));
  $('toLobbyBtn').addEventListener('click', () => socket.emit('backToLobby'));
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

  // 저장해 둔 캐릭터가 있으면 미리보기에 보여줌
  if (state.code) show('lobby'); else show('home');
})();
