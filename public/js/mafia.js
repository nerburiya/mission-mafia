/*
 * 임포스터 모드 화면
 *  - 대기실 설정 (임포스터 수, 얼리기 대기, 회의 시간, 선생님 관전)
 *  - 역할 알림, 얼리기·방해·신고·비상 회의·고치기 버튼
 *  - 회의 (채팅, 투표, 결과), 게임 끝 화면
 */
(function () {
  const SET_KEY = 'mm_settings';
  const DEFAULTS = { impostors: 1, freezeCd: 25, meetingSec: 90, spectate: false };
  const REASON = {
    tasks: '크루원이 미션을 모두 해냈어요!',
    ejected: '임포스터를 모두 찾아냈어요!',
    outnumber: '임포스터가 크루원만큼 남았어요!',
  };

  function init(api) {
    const { socket, game, state, $, toast } = api;
    const st = {
      role: 'crew', mates: [], mode: 'coop', secrets: [], ctx: {},
      freezeAt: 0, sabAt: 0, sabotage: null, meeting: null, selected: null, myVote: null,
      pendingReveal: false,
    };
    const now = () => performance.now();
    const playerInfo = (id) => (state.room && state.room.players.find((p) => p.id === id)) || { id, name: '?' };
    const isHost = () => state.room && state.room.hostId === state.you;

    // ───────── 대기실 설정 (선생님 기기에 저장) ─────────
    let settings = { ...DEFAULTS };
    try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SET_KEY) || '{}') }; } catch (e) { /* 기본값 */ }
    const save = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch (e) { /* 무시 */ } };

    function renderSettings() {
      document.querySelectorAll('#impSeg .seg-btn').forEach((b) => b.classList.toggle('on', Number(b.dataset.n) === settings.impostors));
      $('setCd').value = String(settings.freezeCd);
      $('setMeet').value = String(settings.meetingSec);
      $('setSpectate').checked = settings.spectate;
      $('impOpts').hidden = settings.impostors === 0;
      const players = state.room ? state.room.players : [];
      const n = players.length - (settings.spectate ? 1 : 0);
      const maxK = Math.max(0, Math.floor((n - 1) / 2));
      let note = settings.impostors === 0
        ? '임포스터 없이 다 같이 미션을 하는 협동 모드예요.'
        : `시작할 때 임포스터 ${settings.impostors}명이 몰래 정해지고, 본인 폰에만 알려 줘요.`;
      if (settings.impostors > maxK) note += ` 지금 인원(${n}명)으로는 ${maxK ? `${maxK}명까지` : '임포스터를 넣을 수 없어서 협동 모드로'} 시작해요.`;
      $('setNote').textContent = note;
    }
    document.querySelectorAll('#impSeg .seg-btn').forEach((b) => b.addEventListener('click', () => {
      settings.impostors = Number(b.dataset.n); save(); renderSettings();
    }));
    $('setCd').addEventListener('change', (e) => { settings.freezeCd = Number(e.target.value); save(); });
    $('setMeet').addEventListener('change', (e) => { settings.meetingSec = Number(e.target.value); save(); });
    $('setSpectate').addEventListener('change', (e) => { settings.spectate = e.target.checked; save(); renderSettings(); });

    // ───────── 역할 ─────────
    socket.on('role', (info) => {
      st.role = info.role; st.mates = info.mates || []; st.mode = info.mode;
      game.setRole(info);
      renderRolePanel();
      updateButtons();
      if (st.pendingReveal) { st.pendingReveal = false; showReveal(info); }
    });

    function showReveal(info) {
      if (info.mode !== 'mafia' && info.role !== 'spectator') return;
      const box = $('roleBox');
      box.className = 'role-box' + (info.role === 'impostor' ? ' imp' : info.role === 'spectator' ? ' spec' : '');
      $('roleMates').textContent = '';
      if (info.role === 'impostor') {
        $('roleEmoji').textContent = '😈';
        $('roleTitle').textContent = '당신은 임포스터!';
        $('roleText').textContent = '들키지 않게 친구들을 얼리고 방해해요. 가짜 미션으로 크루원인 척하고, 비밀 임무도 해내 보세요!';
        if (st.mates.length) $('roleMates').textContent = '같은 편: ' + st.mates.map((id) => playerInfo(id).name).join(', ');
      } else if (info.role === 'spectator') {
        $('roleEmoji').textContent = '👀';
        $('roleTitle').textContent = '관전 모드';
        $('roleText').textContent = '역할 없이 맵 전체와 모든 친구를 볼 수 있어요. 누가 임포스터인지는 게임이 끝나야 알 수 있어요.';
      } else {
        $('roleEmoji').textContent = '🧑‍🚀';
        $('roleTitle').textContent = '당신은 크루원!';
        $('roleText').textContent = `미션을 모두 해내거나, 회의에서 임포스터 ${info.impostors}명을 찾아내면 이겨요. 얼음 조각상을 보면 바로 신고하세요!`;
      }
      $('roleOverlay').hidden = false;
    }
    $('roleOk').addEventListener('click', () => { $('roleOverlay').hidden = true; });

    function renderRolePanel() {
      const el = $('panelRole');
      el.className = 'panel-role' + (st.role === 'impostor' ? ' imp' : '');
      el.innerHTML = '';
      const add = (main, sub) => {
        el.appendChild(document.createTextNode(main));
        if (sub) { const s = document.createElement('small'); s.textContent = sub; el.appendChild(s); }
      };
      if (st.mode !== 'mafia' && st.role !== 'spectator') add('🤝 협동 모드', '다 같이 미션을 끝내요');
      else if (st.role === 'impostor') add('😈 임포스터', st.mates.length ? '같은 편: ' + st.mates.map((id) => playerInfo(id).name).join(', ') : '미션은 가짜예요. 들키지 마세요!');
      else if (st.role === 'spectator') add('👀 관전 중', '역할 없이 전체를 봐요');
      else add('🧑‍🚀 크루원', '미션을 하고 임포스터를 찾아요');
      renderSecrets();
    }

    socket.on('secrets', (list) => { st.secrets = list || []; renderSecrets(); });
    function renderSecrets() {
      const box = $('panelSecrets');
      box.innerHTML = '';
      if (st.role !== 'impostor' || !st.secrets.length) return;
      const h = document.createElement('h4'); h.textContent = '🤫 비밀 임무'; box.appendChild(h);
      st.secrets.forEach((s) => {
        const row = document.createElement('div');
        row.className = 'secret' + (s.done ? ' done' : s.failed ? ' failed' : '');
        const mark = s.done ? '✅' : s.failed ? '❌' : '⬜';
        const prog = !s.done && !s.failed && s.goal > 1 ? ` (${s.progress}/${s.goal})` : '';
        row.textContent = `${mark} ${s.text}${prog}`;
        box.appendChild(row);
      });
    }

    // ───────── 버튼 ─────────
    game.hooks.onContext = (c) => { st.ctx = c; updateButtons(); };
    socket.on('cool', (c) => {
      st.freezeAt = now() + c.freeze;
      st.sabAt = c.sabotage < 0 ? Infinity : now() + c.sabotage;
      updateButtons();
    });

    function setActLabel(btn, icon, label, wait) {
      btn.innerHTML = '';
      const top = document.createElement(wait ? 'b' : 'i');
      if (wait) { top.className = 'cd'; top.textContent = String(wait); } else { top.textContent = icon; top.style.fontStyle = 'normal'; }
      const sp = document.createElement('span'); sp.textContent = label;
      btn.appendChild(top); btn.appendChild(sp);
    }

    function updateButtons() {
      const inGame = state.screen === 'game' && !st.meeting && st.mode === 'mafia';
      const alive = !game.meGhost;
      const imp = inGame && st.role === 'impostor' && alive;
      const c = inGame ? st.ctx : {};
      $('actReport').hidden = !c.report;
      $('actEmergency').hidden = !c.emergency;
      $('actFix').hidden = !c.fix;
      $('actFreeze').hidden = !imp;
      $('actSabotage').hidden = !imp;
      if (imp) {
        const fw = Math.ceil(Math.max(0, st.freezeAt - now()) / 1000);
        setActLabel($('actFreeze'), '❄', '얼리기', fw);
        $('actFreeze').disabled = fw > 0 || !c.freeze;
        const sabOn = !!st.sabotage;
        const sw = sabOn ? 0 : Math.ceil(Math.max(0, st.sabAt - now()) / 1000);
        setActLabel($('actSabotage'), '⚡', sabOn ? '방해 중' : '방해', Number.isFinite(sw) ? sw : 0);
        $('actSabotage').disabled = sabOn || sw > 0;
        if ($('actSabotage').disabled) $('sabMenu').hidden = true;
      } else $('sabMenu').hidden = true;
      // 유령/관전 안내
      const gb = $('ghostBanner');
      if (state.screen === 'game' && st.role === 'spectator') { gb.hidden = false; gb.textContent = '👀 관전 중 · 모든 친구가 보여요'; }
      else if (state.screen === 'game' && st.mode === 'mafia' && game.meGhost) { gb.hidden = false; gb.textContent = '👻 유령이 되었어요 · 미션은 계속할 수 있어요'; }
      else gb.hidden = true;
    }
    setInterval(() => {
      if (state.screen !== 'game') return;
      updateButtons();
      tickMeeting();
    }, 250);

    $('actFreeze').addEventListener('click', () => { if (st.ctx.freeze) socket.emit('freeze', { target: st.ctx.freeze }); });
    $('actReport').addEventListener('click', () => { if (st.ctx.report) socket.emit('report', { body: st.ctx.report }); });
    $('actEmergency').addEventListener('click', () => socket.emit('emergency'));
    $('actFix').addEventListener('click', () => socket.emit('fix'));
    $('actSabotage').addEventListener('click', () => { $('sabMenu').hidden = !$('sabMenu').hidden; });
    document.querySelectorAll('#sabMenu button').forEach((b) => b.addEventListener('click', () => {
      socket.emit('sabotage', { type: b.dataset.sab });
      $('sabMenu').hidden = true;
    }));

    socket.on('notice', (msg) => toast(msg));
    socket.on('bodies', (list) => game.setBodies(list));
    socket.on('frozen', () => {
      api.closeMission();
      $('frozenOverlay').hidden = false;
      setTimeout(updateButtons, 100);
    });
    $('frozenOk').addEventListener('click', () => { $('frozenOverlay').hidden = true; });

    // ───────── 방해 ─────────
    function applySabotage(s) {
      st.sabotage = s;
      game.setSabotage(s);
      const b = $('sabBanner');
      if (!s) { b.hidden = true; api.renderTasks(); updateButtons(); return; }
      const what = s.type === 'lights' ? '⚡ 정전!' : '📡 통신 방해!';
      b.hidden = false;
      b.classList.toggle('mine', st.role === 'impostor');
      if (st.role === 'impostor') b.textContent = s.type === 'lights' ? '⚡ 정전 중 · 크루원 시야가 좁아졌어요' : '📡 통신 방해 중 · 크루원 미션 위치가 숨겨졌어요';
      else if (st.role === 'spectator' || game.meGhost) b.textContent = `${what} ${s.roomName}에서 고칠 수 있어요`;
      else b.textContent = `${what} ${s.roomName}에서 고쳐요 (빨간 화살표)`;
      api.renderTasks();
      updateButtons();
    }
    socket.on('sabotage', applySabotage);

    // ───────── 회의 ─────────
    function canVote() {
      return st.meeting && st.role !== 'spectator' && st.meeting.alive.get(state.you) === true && !st.meeting.result;
    }

    socket.on('meeting', (m) => {
      st.meeting = {
        ...m, endsAt: now() + m.left, voted: new Set(m.voted),
        alive: new Map(m.players.map((p) => [p.id, p.alive])), result: null,
      };
      st.selected = null;
      st.myVote = m.voted.includes(state.you) ? 'done' : null;
      api.closeMission();
      $('sabMenu').hidden = true;
      $('frozenOverlay').hidden = true;
      game.setPaused(true);
      $('mtTitle').textContent = m.reason === 'report'
        ? `🚨 신고! ${m.byName}이(가) 얼음이 된 ${m.bodyName}을(를) 발견했어요`
        : `📢 비상 회의! ${m.byName}이(가) 회의를 열었어요`;
      const meAlive = st.meeting.alive.get(state.you);
      $('mtSub').textContent = st.role === 'spectator' ? '👀 관전 중 · 투표하지 않아요'
        : meAlive ? '채팅으로 이야기하고, 임포스터라고 생각하는 친구에게 투표해요. 모르겠으면 건너뛰기!'
          : '👻 유령은 투표할 수 없어요. 유령 채팅은 유령끼리만 보여요.';
      $('mtChat').innerHTML = '';
      $('mtResult').hidden = true;
      $('mtVoteRow').hidden = !canVote();
      $('mtForm').hidden = st.role === 'spectator';
      $('mtInput').placeholder = meAlive ? '채팅으로 의견을 말해요' : '👻 유령끼리 하는 채팅';
      updateVoteButtons();
      renderGrid();
      $('meeting').hidden = false;
      updateButtons();
      tickMeeting();
    });

    function renderGrid() {
      const m = st.meeting;
      if (!m) return;
      const grid = $('mtGrid');
      $('meeting').classList.toggle('many', m.players.length > 8); // 인원이 많으면 작은 카드로 한 화면에
      grid.innerHTML = '';
      const counts = new Map();
      if (m.result) m.result.votes.forEach((v) => counts.set(v.target, (counts.get(v.target) || 0) + 1));
      m.players.forEach((p) => {
        const info = playerInfo(p.id);
        const alive = m.alive.get(p.id);
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'mt-card' + (alive ? '' : ' dead') + (p.id === state.you ? ' me' : '') + (st.selected === p.id ? ' sel' : '')
          + (m.result && m.result.ejected === p.id ? ' out' : '');
        const c = document.createElement('canvas');
        card.appendChild(c);
        const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = info.name; card.appendChild(nm);
        if (m.voted.has(p.id) && !m.result) { const v = document.createElement('span'); v.className = 'voted'; v.textContent = '✓'; card.appendChild(v); }
        if (counts.get(p.id)) { const v = document.createElement('span'); v.className = 'votes'; v.textContent = counts.get(p.id) + '표'; card.appendChild(v); }
        card.addEventListener('click', () => {
          if (!canVote() || st.myVote || !alive) return;
          st.selected = st.selected === p.id ? null : p.id;
          updateVoteButtons();
          renderGrid();
        });
        grid.appendChild(card);
        drawMini(c, info, !alive);
      });
    }

    function drawMini(c, info, dead) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      c.width = 52 * dpr; c.height = 52 * dpr;
      const ctx = c.getContext('2d');
      const paint = () => {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, 52, 52);
        Avatar.drawUnit(ctx, info, 26, 50, { t: 0, showName: false, scale: 0.62, alpha: dead ? 0.6 : 1 });
      };
      paint();
      if (info.img && !Avatar.getImage(info.img)) setTimeout(paint, 150);
    }

    function updateVoteButtons() {
      const vb = $('mtVote'), sb = $('mtSkip');
      if (st.myVote) {
        vb.disabled = true; sb.disabled = true;
        vb.textContent = '투표 완료! 기다리는 중…';
      } else {
        sb.disabled = false;
        vb.disabled = !st.selected;
        vb.textContent = st.selected ? `${playerInfo(st.selected).name}에게 투표` : '친구를 눌러 고르세요';
      }
    }
    $('mtVote').addEventListener('click', () => {
      if (!st.selected || st.myVote) return;
      socket.emit('vote', st.selected);
      st.myVote = st.selected;
      updateVoteButtons();
    });
    $('mtSkip').addEventListener('click', () => {
      if (st.myVote) return;
      socket.emit('vote', 'skip');
      st.myVote = 'skip';
      st.selected = null;
      updateVoteButtons();
      renderGrid();
    });
    socket.on('voted', ({ id }) => { if (st.meeting) { st.meeting.voted.add(id); renderGrid(); } });

    function appendMsg(msg) {
      const box = $('mtChat');
      const d = document.createElement('div');
      d.className = 'msg' + (msg.ghost ? ' ghost' : '');
      const b = document.createElement('b');
      b.style.color = msg.color || '#fff';
      b.textContent = (msg.ghost ? '👻 ' : '') + msg.name;
      d.appendChild(b);
      d.appendChild(document.createTextNode(msg.text));
      box.appendChild(d);
      box.scrollTop = box.scrollHeight;
    }
    socket.on('chat', appendMsg);
    socket.on('chatHistory', (list) => { $('mtChat').innerHTML = ''; list.forEach(appendMsg); });
    $('mtForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('mtInput').value.trim();
      if (!v) return;
      socket.emit('chat', v);
      $('mtInput').value = '';
    });

    function tickMeeting() {
      const m = st.meeting;
      if (!m) return;
      const t = $('mtTimer');
      if (m.result) { t.textContent = '결과'; t.classList.remove('low'); return; }
      const left = Math.max(0, Math.ceil((m.endsAt - now()) / 1000));
      t.textContent = left + '초';
      t.classList.toggle('low', left <= 10);
    }

    socket.on('meetingResult', (r) => {
      if (!st.meeting) return;
      st.meeting.result = r;
      if (r.ejected) st.meeting.alive.set(r.ejected, false);
      $('mtVoteRow').hidden = true;
      const box = $('mtResult');
      box.hidden = false;
      box.className = 'mt-result';
      box.innerHTML = '';
      const skips = r.votes.filter((v) => v.target === 'skip').length;
      let main, sub;
      if (r.ejected) {
        box.classList.add(r.wasImpostor ? 'good' : 'bad');
        main = r.wasImpostor ? `🎉 ${r.ejectedName}은(는) 임포스터였어요!` : `😢 ${r.ejectedName}은(는) 임포스터가 아니었어요…`;
        sub = `남은 임포스터: ${r.impostorsLeft}명` + (r.ejected === state.you ? ' · 나는 이제 👻 유령이에요' : '');
      } else {
        main = r.tie ? '동점이라 아무도 나가지 않았어요' : '아무도 나가지 않았어요';
        sub = `건너뛰기 ${skips}표 · 남은 임포스터: ${r.impostorsLeft}명`;
      }
      box.appendChild(document.createTextNode(main));
      const s = document.createElement('small'); s.textContent = sub; box.appendChild(s);
      renderGrid();
      tickMeeting();
    });

    function closeMeeting() {
      st.meeting = null;
      st.selected = null;
      st.myVote = null;
      $('meeting').hidden = true;
      game.setPaused(false);
    }

    socket.on('resume', (full) => {
      closeMeeting();
      if (state.room) game.setPlayers(state.room.players);
      game.start(state.you, full);
      applySabotage(full.sabotage);
      updateButtons();
      toast('회의가 끝났어요. 다시 출발!');
    });

    // ───────── 게임 끝 ─────────
    socket.on('gameOver', (over) => {
      closeMeeting();
      api.closeMission();
      applySabotage(null);
      $('roleOverlay').hidden = true;
      $('frozenOverlay').hidden = true;
      const impIds = over.roles.filter((r) => r.role === 'impostor').map((r) => r.id);
      game.setRole({ role: st.role === 'impostor' ? 'impostor' : st.role, mates: impIds, mode: st.mode }); // 이제 모두에게 임포스터 이름이 빨간색
      const box = $('overBox');
      const crewWin = over.winner === 'crew';
      box.className = 'overlay-box over-box ' + (crewWin ? 'crew' : 'imp');
      $('overEmoji').textContent = crewWin ? '🎉' : '😈';
      $('overTitle').textContent = crewWin ? '크루원 승리!' : '임포스터 승리!';
      const mine = over.roles.find((r) => r.id === state.you);
      let reason = REASON[over.reason] || '';
      if (mine) {
        const won = (mine.role === 'impostor') === !crewWin;
        reason += ` 나는 ${mine.role === 'impostor' ? '임포스터' : '크루원'}였어요${won ? ' · 이겼어요! 🙌' : '.'}`;
      }
      $('overReason').textContent = reason;
      const list = $('overImps');
      list.innerHTML = '';
      over.impostors.forEach((imp) => {
        const row = document.createElement('div'); row.className = 'over-imp';
        const c = document.createElement('canvas'); row.appendChild(c);
        const right = document.createElement('div');
        const nm = document.createElement('b'); nm.textContent = `😈 ${imp.name}`; right.appendChild(nm);
        imp.secrets.forEach((s) => {
          const d = document.createElement('div'); d.className = 'sec' + (s.done ? ' ok' : '');
          d.textContent = `${s.done ? '✅' : '❌'} ${s.text}`;
          right.appendChild(d);
        });
        row.appendChild(right);
        list.appendChild(row);
        drawMini(c, playerInfo(imp.id), false);
      });
      $('overLobby').hidden = !isHost();
      $('overOverlay').hidden = false;
      updateButtons();
    });
    $('overClose').addEventListener('click', () => { $('overOverlay').hidden = true; });
    $('overLobby').addEventListener('click', () => socket.emit('backToLobby'));

    // ───────── main.js 에서 부르는 것 ─────────
    function reset() {
      closeMeeting();
      st.role = 'crew'; st.mates = []; st.mode = 'coop'; st.secrets = []; st.ctx = {};
      st.sabotage = null;
      ['roleOverlay', 'frozenOverlay', 'overOverlay', 'sabBanner', 'ghostBanner', 'sabMenu'].forEach((id) => { $(id).hidden = true; });
      game.setBodies([]);
      game.setSabotage(null);
      game.setRole({ role: 'crew', mates: [], mode: 'coop' });
      updateButtons();
    }

    return {
      getSettings: () => ({ ...settings }),
      renderSettings,
      onStarted(fresh, full) {
        if (fresh) {
          reset();
          st.pendingReveal = true;
        }
        st.mode = full.mode || st.mode;
        game.setBodies(full.bodies || []);
        applySabotage(full.sabotage || null);
        updateButtons();
      },
      reset,
      isBusy: () => !!st.meeting || !$('overOverlay').hidden || !$('roleOverlay').hidden,
      commsDown: () => !!(st.sabotage && st.sabotage.type === 'comms' && st.role === 'crew'),
    };
  }

  window.Mafia = { init };
})();
