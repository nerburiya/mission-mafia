/*
 * 캐릭터(유닛) 만들기 + 유닛 그리기
 *  - 학생이 올린 그림을 줄이고, 배경을 지우고, 위치/크기를 맞춰 128x128 이미지로 만듭니다.
 *  - look: 'badge'  = 젤리 몸통 위에 동그란 얼굴 배지
 *          'sticker' = 배경을 지운 그림을 그대로 스티커처럼
 */
(function () {
  const OUT = 128;      // 최종 이미지 크기
  const WORK_MAX = 512; // 편집용으로 줄이는 최대 크기

  // ───────── 배경 지우기 (가장자리에서부터 비슷한 색을 투명하게) ─────────
  function removeBackground(srcCanvas, tolerance) {
    const w = srcCanvas.width, h = srcCanvas.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(srcCanvas, 0, 0);
    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    const bg = new Uint8Array(w * h);
    const tol2 = tolerance * tolerance;
    const stack = new Int32Array(w * h);

    function fillFrom(start) {
      if (bg[start]) return;
      const si = start * 4;
      const sr = d[si], sg = d[si + 1], sb = d[si + 2];
      const startTransparent = d[si + 3] < 30;
      let top = 0;
      stack[top++] = start;
      bg[start] = 1;
      while (top > 0) {
        const idx = stack[--top];
        const x = idx % w, y = (idx / w) | 0;
        const nbs = [x > 0 ? idx - 1 : -1, x < w - 1 ? idx + 1 : -1, y > 0 ? idx - w : -1, y < h - 1 ? idx + w : -1];
        for (let k = 0; k < 4; k++) {
          const n = nbs[k];
          if (n < 0 || bg[n]) continue;
          const ni = n * 4;
          let match;
          if (d[ni + 3] < 30) match = true;
          else if (startTransparent) match = false;
          else {
            const dr = d[ni] - sr, dg = d[ni + 1] - sg, db = d[ni + 2] - sb;
            match = dr * dr + dg * dg + db * db <= tol2;
          }
          if (match) { bg[n] = 1; stack[top++] = n; }
        }
      }
    }
    for (let x = 0; x < w; x++) { fillFrom(x); fillFrom((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { fillFrom(y * w); fillFrom(y * w + w - 1); }

    for (let i = 0; i < w * h; i++) {
      if (bg[i]) { d[i * 4 + 3] = 0; continue; }
      // 테두리를 살짝 부드럽게
      const x = i % w, y = (i / w) | 0;
      const edge = (x > 0 && bg[i - 1]) || (x < w - 1 && bg[i + 1]) || (y > 0 && bg[i - w]) || (y < h - 1 && bg[i + w]);
      if (edge) d[i * 4 + 3] = Math.min(d[i * 4 + 3], 170);
    }
    ctx.putImageData(img, 0, 0);
    return out;
  }

  // 투명하지 않은 부분만 잘라내기
  function trimTransparent(canvas) {
    const w = canvas.width, h = canvas.height;
    const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] > 20) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return canvas;
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  // ───────── 편집기 ─────────
  class AvatarMaker {
    constructor(canvas, onChange) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onChange = onChange || (() => {});
      this.source = null;     // 줄인 원본
      this.processed = null;  // 배경 지운 결과
      this.look = 'badge';
      this.removeBg = false;
      this.tolerance = 40;
      this.zoom = 1;
      this.offX = 0; this.offY = 0;
      this.output = null;     // dataURL
      this._bindDrag();
      this._resize();
      this.draw();
    }

    _resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = this.canvas.clientWidth || 240;
      this.canvas.width = size * dpr; this.canvas.height = size * dpr;
      this.size = size; this.dpr = dpr;
    }

    _bindDrag() {
      const pts = new Map();
      let startDist = 0, startZoom = 1;
      const pos = (e) => ({ x: e.clientX, y: e.clientY });
      this.canvas.addEventListener('pointerdown', (e) => {
        this.canvas.setPointerCapture(e.pointerId);
        pts.set(e.pointerId, pos(e));
        if (pts.size === 2) {
          const [a, b] = [...pts.values()];
          startDist = Math.hypot(a.x - b.x, a.y - b.y); startZoom = this.zoom;
        }
      });
      this.canvas.addEventListener('pointermove', (e) => {
        if (!pts.has(e.pointerId) || !this.processed) return;
        const prev = pts.get(e.pointerId), now = pos(e);
        pts.set(e.pointerId, now);
        if (pts.size === 1) {
          this.offX += now.x - prev.x; this.offY += now.y - prev.y;
        } else if (pts.size === 2 && startDist > 0) {
          const [a, b] = [...pts.values()];
          this.setZoom(startZoom * Math.hypot(a.x - b.x, a.y - b.y) / startDist, true);
        }
        this.draw();
      });
      const end = (e) => { if (pts.delete(e.pointerId)) this._commit(); };
      this.canvas.addEventListener('pointerup', end);
      this.canvas.addEventListener('pointercancel', end);
    }

    async loadFile(file) {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise((res, rej) => {
          const im = new Image();
          im.onload = () => res(im); im.onerror = rej; im.src = url;
        });
        const scale = Math.min(1, WORK_MAX / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        this.source = c;
        this.offX = 0; this.offY = 0; this.zoom = 1;
        this._process();
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    setLook(look) { this.look = look; this._process(); }
    setRemoveBg(on) { this.removeBg = on; this._process(); }
    setTolerance(t) { this.tolerance = t; if (this.removeBg) this._process(); }
    setZoom(z, silent) { this.zoom = Math.max(0.3, Math.min(4, z)); if (!silent) { this.draw(); this._commit(); } }

    _process() {
      if (!this.source) { this.draw(); return; }
      let c = this.source;
      if (this.removeBg || this.look === 'sticker') c = removeBackground(c, this.removeBg ? this.tolerance : 1);
      if (this.look === 'sticker') c = trimTransparent(c);
      this.processed = c;
      this.draw();
      this._commit();
    }

    // 편집 화면(정사각형) 안에서 그림이 놓일 위치
    _placement(boxSize) {
      const p = this.processed;
      const fit = boxSize / Math.max(p.width, p.height) * (this.look === 'badge' ? 1.15 : 1);
      const s = fit * this.zoom;
      const k = boxSize / this.size; // 화면 이동량을 박스 크기에 맞게
      const w = p.width * s, h = p.height * s;
      return { x: (boxSize - w) / 2 + this.offX * k, y: (boxSize - h) / 2 + this.offY * k, w, h };
    }

    draw() {
      const ctx = this.ctx, S = this.size;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, S, S);
      // 체크무늬 (투명 표시)
      const cell = 12;
      for (let y = 0; y < S; y += cell) for (let x = 0; x < S; x += cell) {
        ctx.fillStyle = ((x + y) / cell) % 2 ? '#e8e8ef' : '#f7f7fb';
        ctx.fillRect(x, y, cell, cell);
      }
      if (!this.processed) {
        ctx.fillStyle = '#8a8aa0';
        ctx.font = '600 15px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('아래 버튼으로', S / 2, S / 2 - 10);
        ctx.fillText('캐릭터 그림을 골라요', S / 2, S / 2 + 14);
        return;
      }
      const m = 16, box = S - m * 2;
      const pl = this._placement(box);
      ctx.drawImage(this.processed, m + pl.x, m + pl.y, pl.w, pl.h);
      // 틀 바깥은 어둡게
      ctx.save();
      ctx.fillStyle = 'rgba(20,20,35,0.55)';
      ctx.beginPath();
      ctx.rect(0, 0, S, S);
      if (this.look === 'badge') ctx.arc(S / 2, S / 2, box / 2, 0, Math.PI * 2, true);
      else { ctx.moveTo(m, m); ctx.lineTo(m, m + box); ctx.lineTo(m + box, m + box); ctx.lineTo(m + box, m); ctx.closePath(); }
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]);
      ctx.beginPath();
      if (this.look === 'badge') ctx.arc(S / 2, S / 2, box / 2, 0, Math.PI * 2);
      else ctx.rect(m, m, box, box);
      ctx.stroke();
      ctx.restore();
    }

    _commit() {
      if (!this.processed) { this.output = null; this.onChange(null, this.look); return; }
      const c = document.createElement('canvas');
      c.width = OUT; c.height = OUT;
      const ctx = c.getContext('2d');
      if (this.look === 'badge') {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2); ctx.fill();
        ctx.save(); ctx.clip();
      }
      const pl = this._placement(OUT);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.processed, pl.x, pl.y, pl.w, pl.h);
      if (this.look === 'badge') ctx.restore();
      let url = c.toDataURL('image/png');
      if (url.length > 180000) url = c.toDataURL('image/webp', 0.85);
      this.output = url;
      this.onChange(url, this.look);
    }
  }

  // ───────── 유닛 그리기 ─────────
  const imgCache = new Map();
  function getImage(url) {
    if (!url) return null;
    let im = imgCache.get(url);
    if (!im) {
      im = new Image();
      im.src = url;
      imgCache.set(url, im);
    }
    return im.complete && im.naturalWidth ? im : null;
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) + amt, g = ((n >> 8) & 255) + amt, b = (n & 255) + amt;
    r = Math.max(0, Math.min(255, r)); g = Math.max(0, Math.min(255, g)); b = Math.max(0, Math.min(255, b));
    return `rgb(${r},${g},${b})`;
  }

  /**
   * 유닛 하나 그리기. (x, y) = 발 위치
   * opts: { t: 초, moving, dir: 1|-1, me: bool, showName: bool, scale }
   */
  function drawUnit(ctx, player, x, y, opts) {
    const prevAlpha = ctx.globalAlpha;
    if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
    const t = opts.t || 0, moving = !!opts.moving, dir = opts.dir || 1;
    const s = opts.scale || 1;
    const color = player.color || '#3e63dd';
    const img = getImage(player.img);
    const step = moving ? Math.sin(t * 14) : 0;
    const bob = moving ? Math.abs(Math.sin(t * 14)) * 4 : Math.sin(t * 2.2) * 1.2;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);

    // 그림자
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath(); ctx.ellipse(0, 0, 20, 6, 0, 0, Math.PI * 2); ctx.fill();
    if (player.look === 'sticker' && img) {
      // 스티커형은 발밑에 내 색깔 고리
      ctx.strokeStyle = color; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(0, 0, 22, 7, 0, 0, Math.PI * 2); ctx.stroke();
    }

    // 발
    ctx.fillStyle = shade(color, -45);
    ctx.beginPath(); ctx.ellipse(-8 + step * 4, -3 - Math.max(0, step) * 3, 7, 4.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(8 - step * 4, -3 - Math.max(0, -step) * 3, 7, 4.5, 0, 0, Math.PI * 2); ctx.fill();

    ctx.translate(0, -bob);

    if (player.look === 'sticker' && img) {
      // 스티커형: 그림을 그대로, 걸을 때 살짝 기울고 찌그러짐
      const tilt = moving ? Math.sin(t * 14) * 0.08 : 0;
      const squash = moving ? 1 + Math.abs(Math.sin(t * 14)) * 0.05 : 1;
      const size = 68;
      ctx.save();
      ctx.translate(0, -5);
      ctx.rotate(tilt);
      ctx.scale(dir * (2 - squash), squash);
      ctx.drawImage(img, -size / 2, -size, size, size);
      ctx.restore();
    } else {
      // 배지형: 젤리 몸통 + 얼굴 배지
      ctx.fillStyle = color;
      ctx.strokeStyle = shade(color, -60);
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(-17, -6);
      ctx.bezierCurveTo(-21, -22, -15, -34, 0, -34);
      ctx.bezierCurveTo(15, -34, 21, -22, 17, -6);
      ctx.quadraticCurveTo(0, -1, -17, -6);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      // 몸통 반짝임
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.beginPath(); ctx.ellipse(-8 * dir, -24, 4, 6, -0.4 * dir, 0, Math.PI * 2); ctx.fill();

      // 얼굴 배지
      const hy = -46, r = 21;
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(0, hy, r + 3, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = color; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(0, hy, r + 3, 0, Math.PI * 2); ctx.stroke();
      ctx.save();
      ctx.beginPath(); ctx.arc(0, hy, r, 0, Math.PI * 2); ctx.clip();
      if (img) {
        ctx.drawImage(img, -r, hy - r, r * 2, r * 2);
      } else {
        ctx.fillStyle = shade(color, 70);
        ctx.fillRect(-r, hy - r, r * 2, r * 2);
        ctx.fillStyle = shade(color, -70);
        ctx.font = '700 20px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText((player.name || '?').slice(0, 1), 0, hy + 1);
      }
      ctx.restore();
    }
    ctx.restore();

    // 이름표 (뒤집지 않음)
    if (opts.showName !== false) {
      const label = player.name || '';
      ctx.save();
      ctx.font = `700 ${Math.round(12 * s)}px sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const tw = ctx.measureText(label).width + 12 * s;
      const ty = y - (player.look === 'sticker' && img ? 80 : 82) * s - bob * s;
      ctx.fillStyle = opts.me ? 'rgba(255,197,61,0.95)' : (opts.nameBg || 'rgba(20,22,35,0.7)');
      const h = 18 * s;
      roundRect(ctx, x - tw / 2, ty - h / 2, tw, h, h / 2);
      ctx.fill();
      ctx.fillStyle = opts.me ? '#2b2100' : '#fff';
      ctx.fillText(label, x, ty + 0.5);
      ctx.restore();
    }
    ctx.globalAlpha = prevAlpha;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  window.Avatar = { AvatarMaker, drawUnit, getImage, roundRect, shade };
})();
