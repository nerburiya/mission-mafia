/*
 * 미션 글 → 미션 목록 바꾸기 (서버와 브라우저가 같이 씁니다)
 *
 * 한 줄에 미션 하나:   장소 | 종류 | 내용 | ...
 *   퀴즈   : 보기를 적고, 정답 보기 앞에 * 를 붙여요.
 *   주관식 : 내용 뒤에 정답을 적어요. 정답이 여러 개면 | 로 더 적어요.
 *   활동   : 내용만 적어요. 하고 나서 '다 했어요'를 누르면 완료돼요.
 *   인증   : 내용만 적어요. 사진을 찍어 선생님께 보내고, 선생님이 확인 버튼을 눌러야 완료돼요.
 *   말하기 : 내용만 적어요. 교실에 다 들리게 말하고, 선생님이 듣고 확인 버튼을 눌러야 완료돼요.
 *   맨 끝에 > 로 시작하는 칸을 넣으면 맞힌 뒤에 그 말을 보여줘요.
 *   주관식 정답 앞에 = 를 붙이면 띄어쓰기까지 똑같아야 정답이에요. (예: =빨간 맛)
 *   장소를 '숨김'으로 적으면 히든 미션: 맵에 안 보이고, 누구에게도 주지 않아요.
 *     맵 구석 어딘가에 숨겨지고, 그 자리를 밟은 사람에게만 나타나요. 진행률에는 안 들어가요.
 *   # 으로 시작하는 줄은 설명(무시)이에요.
 */
(function (root) {
  const GameMap = (typeof module !== 'undefined' && module.exports) ? require('./map.js') : root.GameMap;

  const TYPE_WORDS = {
    choice: ['퀴즈', '객관식', '선택'],
    text: ['주관식', '정답', '쓰기', '단답'],
    action: ['활동', '미션', '행동'],
    photo: ['인증', '사진', '인증샷'],
    speak: ['말하기', '발표'],
  };
  const ANY_WORDS = ['아무데나', '아무곳', '아무 곳', '랜덤', '자동', '아무데'];
  const HIDDEN_WORDS = ['숨김', '히든', '비밀'];

  const LIMITS = { missions: 120, question: 200, choice: 60, choices: 6, answers: 10, after: 200 };

  const EXAMPLE = [
    '# 한 줄에 미션 하나씩 적어요.   장소 | 종류 | 내용 | ...',
    '# 종류: 퀴즈(정답 보기 앞에 *), 주관식(내용 뒤에 정답), 활동(하고 나서 완료), 인증(사진을 보내면 선생님이 확인), 말하기(선생님이 듣고 확인)',
    '# 장소: 급식실, 과학실, 도서관, 교무실, 보건실, 전기실, 아무데나, 숨김(맵 구석에 숨긴 히든 미션)',
    '# 맨 끝 칸을 > 로 시작하면 맞힌 뒤에 그 말을 보여줘요.',
    '# 주관식 정답 앞에 = 를 붙이면 띄어쓰기까지 맞아야 정답이에요. (예: =빨간 맛)',
    '# 아래는 예시예요. 우리 반 이야기로 바꿔 주세요!',
    '',
    '과학실 | 퀴즈 | 우리 반이 처음 간 현장체험학습 장소는? | *과학관 | 놀이공원 | 고궁 | 동물원 | > 버스에서 다 같이 노래 불렀던 거 기억나요?',
    '급식실 | 퀴즈 | 올해 우리 반이 뽑은 최고의 급식 메뉴는? | 김치볶음밥 | *돈가스 | 떡볶이 | 짜장면',
    '도서관 | 주관식 | 우리 반 급훈을 적어 보세요 | 함께 웃는 우리',
    '교무실 | 주관식 | 선생님이 가장 자주 하신 말은? (두 글자) | 집중 | > 집중! 하면 다 같이 "짝짝" 했었죠',
    '보건실 | 활동 | 올해 나를 도와준 친구를 떠올리고, 그 친구에게 고맙다고 말하고 오세요 | > 따뜻한 마음 고마워요!',
    '전기실 | 인증 | 근처 친구와 우리 반 단체 사진 포즈를 하고 사진을 찍어 보내요',
    '아무데나 | 퀴즈 | 체육대회에서 우리 반이 가장 잘한 종목은? | *줄다리기 | 이어달리기 | 피구 | 단체 줄넘기',
    '아무데나 | 주관식 | 우리 반 학생은 모두 몇 명일까요? (숫자만) | 20 | 20명',
  ].join('\n');

  function roomIdFromWord(word) {
    const w = word.replace(/\s/g, '');
    if (ANY_WORDS.some((a) => a.replace(/\s/g, '') === w)) return 'any';
    if (HIDDEN_WORDS.includes(w)) return 'hidden';
    const r = GameMap.rooms.find((room) => room.name === w || room.id === w);
    return r ? r.id : null;
  }

  function typeFromWord(word) {
    const w = word.replace(/\s/g, '');
    for (const [type, words] of Object.entries(TYPE_WORDS)) if (words.includes(w)) return type;
    return null;
  }

  // keepSpace: 띄어쓰기는 남기고 (여러 칸은 한 칸으로) 비교
  function normalizeAnswer(s, keepSpace) {
    let t = String(s || '').normalize('NFC').toLowerCase();
    if (keepSpace) t = t.replace(/\s+/g, ' ').trim();
    return t.replace(keepSpace ? /[.,!?~'"`·:;()\[\]{}\-_/\\]/g : /[\s.,!?~'"`·:;()\[\]{}\-_/\\]/g, '');
  }

  function clip(s, n) { return String(s).trim().slice(0, n); }

  /** 글 → { missions: [...], errors: [{ line, message }] } */
  function parseMissions(text) {
    const missions = [];
    const errors = [];
    const roomNames = GameMap.rooms.map((r) => r.name).join(', ');
    String(text || '').split(/\r?\n/).forEach((raw, idx) => {
      const line = raw.trim();
      const ln = idx + 1;
      if (!line || line.startsWith('#')) return;
      const parts = line.split('|').map((p) => p.trim());
      if (parts.length < 3) {
        errors.push({ line: ln, message: '장소 | 종류 | 내용 순서로 | 를 넣어 적어 주세요.' });
        return;
      }
      const [roomWord, typeWord, question, ...rest] = parts;
      const room = roomIdFromWord(roomWord);
      if (!room) { errors.push({ line: ln, message: `'${roomWord}'은(는) 없는 장소예요. (${roomNames}, 아무데나)` }); return; }
      const type = typeFromWord(typeWord);
      if (!type) { errors.push({ line: ln, message: `'${typeWord}'은(는) 없는 종류예요. (퀴즈, 주관식, 활동, 인증, 말하기)` }); return; }
      if (!question) { errors.push({ line: ln, message: '미션 내용을 적어 주세요.' }); return; }

      const afterParts = rest.filter((p) => p.startsWith('>'));
      const after = afterParts.length ? clip(afterParts.map((p) => p.slice(1).trim()).join(' '), LIMITS.after) : '';
      const fields = rest.filter((p) => p && !p.startsWith('>'));

      const m = { id: 'm' + (missions.length + 1), line: ln, room, type, question: clip(question, LIMITS.question), after };

      if (type === 'choice') {
        if (fields.length < 2) { errors.push({ line: ln, message: '퀴즈는 보기를 2개 이상 적어 주세요.' }); return; }
        if (fields.length > LIMITS.choices) { errors.push({ line: ln, message: `보기는 ${LIMITS.choices}개까지 적을 수 있어요.` }); return; }
        m.choices = fields.map((f) => clip(f.replace(/^\*/, '').replace(/\*$/, ''), LIMITS.choice));
        m.answers = fields.map((f, i) => (/^\*|\*$/.test(f) ? i : -1)).filter((i) => i >= 0);
        if (!m.answers.length) { errors.push({ line: ln, message: '정답 보기 앞에 * 를 붙여 주세요. (예: *돈가스)' }); return; }
      } else if (type === 'text') {
        if (!fields.length) { errors.push({ line: ln, message: '주관식은 내용 뒤에 정답을 적어 주세요.' }); return; }
        m.answers = fields.slice(0, LIMITS.answers).map((f) => clip(f, LIMITS.choice));
        if (!m.answers.some((a) => normalizeAnswer(a.replace(/^=/, '')))) { errors.push({ line: ln, message: '정답이 비어 있어요.' }); return; }
      }
      if (missions.length >= LIMITS.missions) { errors.push({ line: ln, message: `미션은 ${LIMITS.missions}개까지 만들 수 있어요.` }); return; }
      missions.push(m);
    });
    return { missions, errors };
  }

  function checkAnswer(mission, answer) {
    if (mission.type === 'action') return true;
    if (mission.type === 'photo' || mission.type === 'speak') return false; // 선생님이 보거나 듣고 확인
    if (mission.type === 'choice') return mission.answers.includes(Number(answer));
    if (!normalizeAnswer(answer)) return false;
    return mission.answers.some((x) => (x.startsWith('=')
      ? normalizeAnswer(x.slice(1), true) === normalizeAnswer(answer, true)
      : normalizeAnswer(x) === normalizeAnswer(answer)));
  }

  const TYPE_LABEL = { choice: '퀴즈', text: '주관식', action: '활동', photo: '인증', speak: '말하기' };

  const Missions = { parseMissions, checkAnswer, normalizeAnswer, EXAMPLE, TYPE_LABEL, LIMITS };
  if (typeof module !== 'undefined' && module.exports) module.exports = Missions;
  else root.Missions = Missions;
})(typeof self !== 'undefined' ? self : this);
