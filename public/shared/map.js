/*
 * 학교 맵 정의 (서버와 브라우저가 같이 씁니다)
 * ─────────────────────────────────────────────
 * 맵은 타일(칸) 단위로 만듭니다. 한 칸 = TILE 픽셀.
 * 방(rooms)과 복도(halls)를 사각형으로 적으면, 바깥 테두리 벽은 자동으로 생깁니다.
 * 방과 복도가 맞닿은 부분은 자동으로 문(통로)이 됩니다.
 *
 * 맵을 바꾸고 싶으면 아래 rooms / halls 의 x, y, w, h 숫자만 고치면 됩니다.
 *   x, y : 왼쪽 위 칸 위치   w, h : 가로/세로 칸 수
 */
(function (root) {
  const TILE = 48;
  // 25명 안팎이 놀기 좋게 처음 맵(40×28)을 1.3배로 넓힌 크기
  const COLS = 52;
  const ROWS = 37;

  const rooms = [
    { id: 'cafe',   name: '급식실', x: 18, y: 3,  w: 16, h: 10, color: '#e9dcc3', spawn: true },
    { id: 'sci',    name: '과학실', x: 3,  y: 3,  w: 11, h: 9,  color: '#cfe3e8' },
    { id: 'lib',    name: '도서관', x: 38, y: 3,  w: 11, h: 9,  color: '#e6d3e8' },
    { id: 'office', name: '교무실', x: 3,  y: 23, w: 11, h: 11, color: '#d9e6cf' },
    { id: 'nurse',  name: '보건실', x: 20, y: 25, w: 10, h: 9,  color: '#f1d6d6' },
    { id: 'elec',   name: '전기실', x: 38, y: 23, w: 11, h: 11, color: '#e8e2c8' },
  ];

  const HALL_COLOR = '#c9c6bf';
  const halls = [
    { x: 14, y: 5,  w: 4,  h: 4 },  // 과학실 ↔ 급식실
    { x: 34, y: 5,  w: 4,  h: 4 },  // 급식실 ↔ 도서관
    { x: 23, y: 13, w: 6,  h: 12 }, // 급식실 ↔ 보건실 (세로 복도)
    { x: 5,  y: 16, w: 44, h: 4 },  // 가운데 긴 복도
    { x: 6,  y: 12, w: 4,  h: 4 },  // 과학실 ↔ 복도
    { x: 6,  y: 20, w: 4,  h: 3 },  // 복도 ↔ 교무실
    { x: 42, y: 12, w: 4,  h: 4 },  // 도서관 ↔ 복도
    { x: 42, y: 20, w: 4,  h: 3 },  // 복도 ↔ 전기실
  ];

  // grid[y][x]: 0 = 빈 공간(밖), 1 = 바닥, 2 = 벽
  // area[y][x]: 바닥이 속한 방 번호 (-1 = 복도)
  const grid = [];
  const area = [];
  for (let y = 0; y < ROWS; y++) {
    grid.push(new Array(COLS).fill(0));
    area.push(new Array(COLS).fill(-1));
  }
  halls.forEach((r) => {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) grid[y][x] = 1;
  });
  rooms.forEach((r, i) => {
    for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) { grid[y][x] = 1; area[y][x] = i; }
  });
  // 바닥 옆의 빈 칸은 벽으로
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (grid[y][x] !== 0) continue;
      let nearFloor = false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const ny = y + dy, nx = x + dx;
        if (ny >= 0 && ny < ROWS && nx >= 0 && nx < COLS && grid[ny][nx] === 1) nearFloor = true;
      }
      if (nearFloor) grid[y][x] = 2;
    }
  }

  function isSolidTile(tx, ty) {
    if (tx < 0 || ty < 0 || tx >= COLS || ty >= ROWS) return true;
    return grid[ty][tx] !== 1;
  }
  function isSolidAt(px, py) {
    return isSolidTile(Math.floor(px / TILE), Math.floor(py / TILE));
  }

  // 원(캐릭터)이 벽과 겹치는지
  function circleHitsWall(cx, cy, r) {
    const x0 = Math.floor((cx - r) / TILE), x1 = Math.floor((cx + r) / TILE);
    const y0 = Math.floor((cy - r) / TILE), y1 = Math.floor((cy + r) / TILE);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        if (!isSolidTile(tx, ty)) continue;
        const nx = Math.max(tx * TILE, Math.min(cx, tx * TILE + TILE));
        const ny = Math.max(ty * TILE, Math.min(cy, ty * TILE + TILE));
        const dx = cx - nx, dy = cy - ny;
        if (dx * dx + dy * dy < r * r) return true;
      }
    }
    return false;
  }

  // 막힌 방향 옆으로 조금 비키면 지나갈 수 있는지 (문 모서리에 걸리지 않게)
  function nudge(px, py, r, axis) {
    for (let s = 2; s <= r * 0.8; s += 2) {
      if (axis === 'y') {
        if (!circleHitsWall(px, py + s, r)) return s;
        if (!circleHitsWall(px, py - s, r)) return -s;
      } else {
        if (!circleHitsWall(px + s, py, r)) return s;
        if (!circleHitsWall(px - s, py, r)) return -s;
      }
    }
    return 0;
  }

  // 벽에 막히면 미끄러지듯 이동하고, 문 모서리에 살짝 걸리면 옆으로 비켜 줌
  function moveWithCollision(x, y, dx, dy, r) {
    let nx = x, ny = y;
    if (dx) {
      if (!circleHitsWall(x + dx, y, r)) nx = x + dx;
      else if (Math.abs(dy) < Math.abs(dx) * 0.5) {
        const n = nudge(x + dx, y, r, 'y');
        if (n) ny = y + Math.sign(n) * Math.min(Math.abs(dx), Math.abs(n));
      }
    }
    if (dy) {
      if (!circleHitsWall(nx, ny + dy, r)) ny = ny + dy;
      else if (Math.abs(dx) < Math.abs(dy) * 0.5) {
        const n = nudge(nx, ny + dy, r, 'x');
        if (n) nx = nx + Math.sign(n) * Math.min(Math.abs(dy), Math.abs(n));
      }
    }
    if (circleHitsWall(nx, ny, r)) return { x, y };
    return { x: nx, y: ny };
  }

  // 두 점 사이에 벽이 있는지 (시야 판정)
  function lineOfSight(x0, y0, x1, y1) {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.ceil(dist / (TILE / 4));
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      if (isSolidAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)) return false;
    }
    return true;
  }

  function spawnPoints(n) {
    const room = rooms.find((r) => r.spawn) || rooms[0];
    const cx = (room.x + room.w / 2) * TILE, cy = (room.y + room.h / 2) * TILE;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const ring = Math.floor(i / 10), k = i % 10;
      const rad = TILE * (1.6 + ring * 1.2);
      const a = (k / 10) * Math.PI * 2 + ring * 0.3;
      pts.push({ x: cx + Math.cos(a) * rad, y: cy + Math.sin(a) * rad * 0.7 });
    }
    return pts;
  }

  function randomFloorPoint() {
    for (let i = 0; i < 500; i++) {
      const tx = Math.floor(Math.random() * COLS), ty = Math.floor(Math.random() * ROWS);
      if (grid[ty][tx] === 1) return { x: tx * TILE + TILE / 2, y: ty * TILE + TILE / 2 };
    }
    return spawnPoints(1)[0];
  }

  function roomAt(px, py) {
    const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
    const ai = area[ty] ? area[ty][tx] : -1;
    return ai >= 0 ? rooms[ai] : null;
  }

  // 임포스터 모드에서 쓰는 장소 (칸 가운데)
  const at = (tx, ty) => ({ x: tx * TILE + TILE / 2, y: ty * TILE + TILE / 2 });
  const POINTS = {
    emergency: { ...at(25.5, 7.5), room: 'cafe' },                 // 급식실 가운데 비상 버튼
    lights: { ...at(43, 25), room: 'elec', name: '전기실' },        // 정전 고치는 곳
    comms: { ...at(8, 27), room: 'office', name: '교무실' },        // 통신 방해 고치는 곳
  };

  const GameMap = {
    TILE, COLS, ROWS, WIDTH: COLS * TILE, HEIGHT: ROWS * TILE,
    rooms, halls, grid, area, HALL_COLOR, POINTS,
    isSolidTile, isSolidAt, circleHitsWall, moveWithCollision, lineOfSight,
    spawnPoints, randomFloorPoint, roomAt,
    PLAYER_RADIUS: 18,
    PLAYER_SPEED: 210, // 초당 픽셀
    VISION_RADIUS: TILE * 4.2,
    // 버튼이 켜지는 거리 (화면 기준). 서버는 통신 지연을 생각해 조금 더 넉넉히 받아 줌
    FREEZE_RANGE: TILE * 1.6,
    REPORT_RANGE: TILE * 2.2,
    USE_RANGE: TILE * 1.6,
    LIGHTS_VISION: 0.42, // 정전 때 크루원 시야 비율
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GameMap;
  else root.GameMap = GameMap;
})(typeof self !== 'undefined' ? self : this);
