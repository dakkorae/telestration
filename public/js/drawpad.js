// 터치/펜/마우스 공용 그림판
// 내부 해상도를 고정(기본 720x720)해서 기기 크기와 상관없이 같은 그림이 되도록 한다.

export class DrawPad {
  constructor(canvas, { size = 720, onChange } = {}) {
    this.c = canvas;
    this.c.width = this.c.height = size;
    this.ctx = canvas.getContext('2d');
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.strokes = [];
    this.cur = null;
    this.pointerId = null;
    this.color = '#222222';
    this.size = 10;
    this.eraser = false;
    this.locked = false;
    this.onChange = onChange || (() => {});
    this.redraw();

    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  pos(e) {
    const r = this.c.getBoundingClientRect();
    return [
      ((e.clientX - r.left) * this.c.width) / r.width,
      ((e.clientY - r.top) * this.c.height) / r.height,
    ];
  }

  down(e) {
    if (this.locked || this.pointerId !== null) return; // 두 번째 손가락 무시(손바닥/핀치)
    e.preventDefault();
    this.pointerId = e.pointerId;
    try { this.c.setPointerCapture(e.pointerId); } catch {}
    this.cur = {
      color: this.eraser ? '#ffffff' : this.color,
      width: this.eraser ? this.size * 2.2 : this.size,
      pts: [this.pos(e)],
    };
    this.strokes.push(this.cur);
    this.drawDot(this.cur);
  }

  move(e) {
    if (!this.cur || e.pointerId !== this.pointerId) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of evs.length ? evs : [e]) {
      const p = this.pos(ev);
      const pts = this.cur.pts;
      const last = pts[pts.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.2) continue;
      pts.push(p);
      this.drawSegment(this.cur, pts.length - 1);
    }
  }

  up(e) {
    if (e.pointerId !== this.pointerId) return;
    this.pointerId = null;
    if (this.cur) {
      const s = this.cur;
      this.cur = null;
      if (s.pts.length > 1) this.drawSegment(s, s.pts.length, true);
      this.onChange();
    }
  }

  setStyle(s) {
    this.ctx.strokeStyle = s.color;
    this.ctx.fillStyle = s.color;
    this.ctx.lineWidth = s.width;
  }

  drawDot(s) {
    const [x, y] = s.pts[0];
    this.setStyle(s);
    this.ctx.beginPath();
    this.ctx.arc(x, y, s.width / 2, 0, Math.PI * 2);
    this.ctx.fill();
  }

  mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }

  // i번째 점까지 부드러운 곡선(중점 이차곡선)으로 이어 그린다
  drawSegment(s, i, finish = false) {
    const p = s.pts;
    const ctx = this.ctx;
    this.setStyle(s);
    ctx.beginPath();
    if (finish) {
      const a = p[p.length - 2], b = p[p.length - 1];
      ctx.moveTo(...this.mid(a, b));
      ctx.lineTo(...b);
    } else if (i === 1) {
      ctx.moveTo(...p[0]);
      ctx.lineTo(...this.mid(p[0], p[1]));
    } else {
      ctx.moveTo(...this.mid(p[i - 2], p[i - 1]));
      ctx.quadraticCurveTo(...p[i - 1], ...this.mid(p[i - 1], p[i]));
    }
    ctx.stroke();
  }

  drawStroke(s) {
    this.drawDot(s);
    for (let i = 1; i < s.pts.length; i++) this.drawSegment(s, i);
    if (s.pts.length > 1) this.drawSegment(s, s.pts.length, true);
  }

  redraw() {
    const ctx = this.ctx;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, this.c.width, this.c.height);
    for (const s of this.strokes) this.drawStroke(s);
  }

  undo() { this.strokes.pop(); this.redraw(); this.onChange(); }
  clear() { this.strokes = []; this.redraw(); this.onChange(); }
  reset() { this.cur = null; this.pointerId = null; this.clear(); }
  isEmpty() { return this.strokes.length === 0; }

  // JPEG로 압축(흰 배경) — 한 장에 대략 20~60KB
  toDataURL() { return this.c.toDataURL('image/jpeg', 0.72); }
}
