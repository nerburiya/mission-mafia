/*
 * 미션 글 → 미션 목록 바꾸기 (서버와 브라우저가 같이 씁니다)
 *
 * 한 줄에 미션 하나:   장소 | 종류 | 내용 | ...
 *   퀴즈   : 보기를 적고, 정답 보기 앞에 * 를 붙여요.
 *   주관식 : 내용 뒤에 정답을 적어요. 정답이 여러 개면 | 로 더 적어요.
 *   활동   : 내용만 적어요. 하고 나서 '다 했어요'를 누르면 완료돼요.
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
  };
  const ANY_WORDS = ['아무데나', '아무곳', '아무 곳', '랜덤', '자동', '아무데'];
  const HIDDEN_WORDS = ['숨김', '히든', '비밀'];

  const LIMITS = { missions: 120, question: 200, choice: 60, choices: 6, answers: 10, after: 200 };

  const EXAMPLE = [
    '# 한 줄에 미션 하나씩 적어요.   장소 | 종류 | 내용 | ...',
    '# 종류: 퀴즈(정답 보기 앞에 *), 주관식(내용 뒤에 정답), 활동(하고 나서 완료)',
    '# 장소: 급식실, 과학실, 도서관, 교무실, 보건실, 전기실, 아무데나, 숨김(맵 구석에 숨긴 히든 미션)',
    '# 맨 끝 칸을 > 로 시작하면 맞힌 뒤에 그 말을 보여줘요.',
    '# 주관식 정답 앞에 = 를 붙이면 띄어쓰기까지 맞아야 정답이에요. (예: =빨간 맛)',
    '# 아래는 우리 반 친구들이 낸 퀴즈예요.',
    '',
    '교무실 | 퀴즈 | 강우혁 선생님, 강다은, 강연우 중 본관이 다른 한 사람은? | *강우혁 선생님 | 강다은 | 강연우 | > 강우혁쌤💕💕 (강다은 출제)',
    '보건실 | 주관식 | 강다은의 강아지 이름은? | 구름이 | 구름 | > (박가연 출제)',
    '급식실 | 퀴즈 | 내가 베스킨라빈스에서 제일 좋아하는 것은? (힌트: 심플 이즈 베스트) | 엄마는 외계인 | 민트 초콜릿 칩 | 아몬드 봉봉 | *요거트31 | > (강연우 출제)',
    '과학실 | 퀴즈 | 정하진과 닮은 강아지 종의 이름은 무엇일까요? | 말티즈 | 푸들 | *아프간 하운드 | 시바견 | > (진예원 출제)',
    '급식실 | 주관식 | 우리 반에서 가장 귀여운 예원이가 좋아하는 과일은? (하나만 적어도 정답) | 망고 | 바나나 | 망고, 바나나 | 바나나, 망고 | > 망고, 바나나 둘 다 좋아해요! (정하진 출제)',
    '도서관 | 주관식 | 진예원을 가장 닮은 캐릭터는? | 우사기 | > (김혜린 출제)',
    '도서관 | 퀴즈 | 윤수아의 희망 진로는? | 선생님 | 간호사 | *베이비시터 | 유튜버 | > (윤수아 출제)',
    '전기실 | 주관식 | 이강은의 1학기 기숙사 번호는? (숫자만) | 518 | 518호 | > (이강은 출제)',
    '교무실 | 주관식 | 우혁쌤 베이비의 이름은? | 강시현 | 시현 | 시현이 | > (김하윤 출제)',
    '전기실 | 퀴즈 | 서정이는 학탈을 몇 번 해 보았을까요?😍🥰🫰 | 1번 | 3번 | 10번 | *셀 수 없음 | > (김정원 출제)',
    '도서관 | 퀴즈 | 강우혁 선생님 휴대폰에 저장된 21기 사진 및 영상은 400개 이상이다. | *Y | N | > (강우혁 선생님 출제)',
    '보건실 | 주관식 | 강우혁 선생님 휴대폰에 저장된 21기 첫 사진의 장소는? | 국기게양대 | 중앙계단 | > (강우혁 선생님 출제)',
    '급식실 | 주관식 | 체육대회 입장곡 중 마지막 곡은? [띄어쓰기 주의] | =빨간 맛 | > (강우혁 선생님 출제)',
    '전기실 | 주관식 | 체육대회에서 2등의 점수는 1100점이었습니다. 그렇다면 우리 반은 몇 점이었을까요? [숫자만 입력하세요] | 1400 | > (강우혁 선생님 출제)',
    '숨김 | 주관식 | 🔍 히든 퀴즈! 강우혁 선생님이 생각하는 1-7반의 빛나는 순간은 언제일까요? [두 글자] | 전부 | > 1-7반의 모든 순간이 빛났어요 ✨ (강우혁 선생님 출제)',
    '과학실 | 퀴즈 | 조수아가 가장 좋아하는 정원이의 사진은? | *정원이가 치킨을 뜯으며 엄지척을 하는 사진 | 정원이가 짜장면을 먹으며 입을 거대하게 벌리는 사진 | 정원이가 진지한 표정으로 잠을 참는 사진 | 정원이가 해솔이의 웃음에 놀라 당황하는 사진',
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
      if (!type) { errors.push({ line: ln, message: `'${typeWord}'은(는) 없는 종류예요. (퀴즈, 주관식, 활동)` }); return; }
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
    if (mission.type === 'choice') return mission.answers.includes(Number(answer));
    if (!normalizeAnswer(answer)) return false;
    return mission.answers.some((x) => (x.startsWith('=')
      ? normalizeAnswer(x.slice(1), true) === normalizeAnswer(answer, true)
      : normalizeAnswer(x) === normalizeAnswer(answer)));
  }

  const TYPE_LABEL = { choice: '퀴즈', text: '주관식', action: '활동' };

  const Missions = { parseMissions, checkAnswer, normalizeAnswer, EXAMPLE, TYPE_LABEL, LIMITS };
  if (typeof module !== 'undefined' && module.exports) module.exports = Missions;
  else root.Missions = Missions;
})(typeof self !== 'undefined' ? self : this);
