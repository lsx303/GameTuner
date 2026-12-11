// scene.js — O2c “授权圈” sample. Dark Tech Keynote grammar, 1920×1080, deterministic window.render(t).
import * as E from './engine.js';

Object.assign(E.FONT, { ui: 'Inter', disp: 'Inter', mono: 'JBMono' });
const CJK = (px, wt = 500) => `${wt} ${px}px Inter, "Noto Sans SC"`;
const MONO = (px, wt = 400) => `${wt} ${px}px JBMono, "Noto Sans SC"`;

const W = E.W, H = E.H, TAU = E.TAU;
const { seg, ss, eo, eio, back, lerp, clamp, rgba } = E;

// ── composition ───────────────────────────────────────────────
const C = { x: 760, y: 540 }, R = 292;
const LX = 1200, LW = 420, CH = 62;
const ROW = [150, 254, 358, 462, 566, 670];

const KEYS = [
  { k: 'r.ShadowQuality', cn: '阴影质量', v0: '高', v1: '中', learn: true },
  { k: 'r.TextureQuality', cn: '纹理质量', v0: '中', v1: '中', learn: true },
  { k: 'r.ViewDistanceQuality', cn: '可视距离', v0: '高', v1: '高' },
  { k: 'r.EffectsQuality', cn: '特效质量', v0: '高', v1: '高' },
  { k: 'r.VSync', cn: '垂直同步', v0: '关', v1: '关' },
  { k: 'r.AntiAliasingQuality', cn: '抗锯齿', v0: '高', v1: '高' },
];

// ── beats (seconds) ───────────────────────────────────────────
const T = {
  ringIn: [0.55, 2.25],
  chipIn: 1.55, chipStep: 0.085,
  lit1: 2.95, flip1: [3.40, 3.86],
  fly1: [4.55, 6.05],
  lit2: 6.35, fly2: [6.95, 7.95],
  hit: [8.35, 9.15, 9.95, 10.70],
  seal: [11.55, 12.15],
  dim: [11.85, 12.95],
  dur: 16,
};
const INSIDE_Y = [480, 568];

// ── small helpers ─────────────────────────────────────────────
const hexA = (h, a) => rgba(h, a);
function txt(g, s, x, y, font, color, opt = {}) {
  const { align = 'left', base = 'alphabetic', ls = 0, alpha = 1 } = opt;
  g.save();
  g.font = font; g.fillStyle = color; g.textAlign = align; g.textBaseline = base;
  g.globalAlpha *= alpha;
  if (ls && 'letterSpacing' in g) g.letterSpacing = `${ls}px`;
  g.fillText(s, x, y);
  if (ls && 'letterSpacing' in g) g.letterSpacing = '0px';
  g.restore();
}
const contactX = row => {
  const dy = ROW[row] + CH / 2 - C.y;
  return C.x + Math.sqrt(Math.max(40, R * R - dy * dy));
};

// ── row chip (outside the circle) ─────────────────────────────
function rowChip(g, i, t, o) {
  const { dx = 0, alpha = 1, lit = 0, mute = 0, squash = 0, flash = 0 } = o;
  const d = KEYS[i], y = ROW[i], x = LX + dx;
  const a = alpha;
  if (a <= 0.01) return;
  const accent = E.PAL.accent;

  g.save();
  g.globalAlpha *= a;
  if (squash) { g.translate(x, y + CH / 2); g.scale(1 - 0.09 * squash, 1 + 0.04 * squash); g.translate(-x, -(y + CH / 2)); }

  const stroke = lit > 0.02 ? hexA(accent, 0.30 + 0.35 * lit) : E.PAL.line;
  E.panel(g, x, y, LW, CH, { r: 14, stroke, shadow: 1, alpha: 1 });

  if (lit > 0.01) {
    g.save(); g.globalAlpha *= lit;
    g.fillStyle = hexA(accent, 0.10); E.rr(g, x, y, LW, CH, 14); g.fill();
    g.fillStyle = accent; g.shadowColor = hexA(accent, 0.9); g.shadowBlur = 18;
    E.rr(g, x, y + 14, 3, CH - 28, 1.5); g.fill();
    g.restore();
  }
  if (flash > 0) { g.save(); g.globalAlpha *= flash * 0.30; g.fillStyle = '#ffffff'; E.rr(g, x, y, LW, CH, 14); g.fill(); g.restore(); }

  const kc = mute > 0.5 ? E.PAL.mute : (lit > 0.3 ? accent : E.PAL.text);
  txt(g, d.k, x + 24, y + 27, MONO(17, 400), kc, { alpha: 1 - mute * 0.25 });
  txt(g, d.cn, x + 24, y + 49, CJK(15, 400), mute > 0.5 ? E.PAL.mute : E.PAL.dim);

  // value cell: flips 高 → 中 with a short vertical slide
  let v = d.v0, va = 1, vy = 0, vb = d.v0;
  if (i === 0) {
    const p = seg(t, T.flip1[0], T.flip1[1]);
    v = p < 0.5 ? d.v0 : d.v1; va = 1; vy = Math.sin(p * Math.PI) * 3;
    if (p > 0.42 && p < 0.58) vb = null;
  }
  const vc = mute > 0.5 ? E.PAL.mute : (lit > 0.3 ? accent : E.PAL.dim);
  if (vb !== null) txt(g, v, x + LW - 24, y + 36 + vy, MONO(19, 500), vc, { align: 'right' });
  g.restore();
}

// ── compact token (inside the circle) ─────────────────────────
function token(g, i, x, y, w, h, o) {
  const { alpha = 1, lit = 1, scale = 1 } = o;
  if (alpha <= 0.01) return;
  const accent = E.PAL.accent, d = KEYS[i];
  g.save();
  g.globalAlpha *= alpha;
  g.translate(x + w / 2, y + h / 2); g.scale(scale, scale); g.translate(-(x + w / 2), -(y + h / 2));
  E.panel(g, x, y, w, h, { r: 12, stroke: hexA(accent, 0.45 * lit), shadow: 0.7 });
  g.save();
  g.fillStyle = hexA(accent, 0.10 * lit); E.rr(g, x, y, w, h, 12); g.fill();
  g.fillStyle = accent; g.shadowColor = hexA(accent, 0.9); g.shadowBlur = 14;
  g.beginPath(); g.arc(x + 20, y + h / 2, 4.2, 0, TAU); g.fill();
  g.restore();
  txt(g, d.k, x + 36, y + h / 2 + 5, MONO(13, 400), lit > 0.3 ? E.PAL.text : E.PAL.dim);
  g.restore();
}

// ── the ring ──────────────────────────────────────────────────
function ring(g, p, seal, t) {
  const a0 = -Math.PI / 2;
  const accent = E.PAL.accent;
  g.save();
  // soft light behind the whole scope so the interior reads as a lit region, not a drawn outline
  if (p > 0) E.glow(g, C.x, C.y, R * 1.6, accent, 0.055 * p);
  // interior
  if (p > 0) {
    const gr = g.createRadialGradient(C.x, C.y, R * 0.15, C.x, C.y, R);
    gr.addColorStop(0, hexA(accent, 0.095 * (0.4 + 0.6 * p)));
    gr.addColorStop(0.75, hexA(accent, 0.055 * p));
    gr.addColorStop(1, hexA(accent, 0.014 * p));
    g.fillStyle = gr; g.beginPath(); g.arc(C.x, C.y, R, 0, TAU); g.fill();
  }
  // boundary
  g.lineWidth = 1.4; g.lineCap = 'round';
  g.strokeStyle = hexA(accent, 0.5 * (0.35 + 0.65 * Math.min(1, p * 3)));
  g.shadowColor = hexA(accent, 0.75); g.shadowBlur = 16;
  g.beginPath(); g.arc(C.x, C.y, R, a0, a0 + TAU * p); g.stroke();
  // travelling head
  if (p > 0 && p < 1) {
    const ah = a0 + TAU * p;
    g.fillStyle = '#ffffff'; g.shadowBlur = 12;
    g.beginPath(); g.arc(C.x + Math.cos(ah) * R, C.y + Math.sin(ah) * R, 2.6, 0, TAU); g.fill();
  }
  g.shadowColor = 'transparent';
  // inner hairline: the boundary has thickness, so "inside" is a place, not a line
  if (p > 0.98) {
    g.lineWidth = 1; g.strokeStyle = hexA(accent, 0.13);
    g.beginPath(); g.arc(C.x, C.y, R - 7, 0, TAU); g.stroke();
  }
  // seal: one bright pass + pulse
  if (seal > 0) {
    const sp = seg(seal, 0, 0.62), pulse = 1 - Math.abs(seal * 2 - 1);
    if (sp < 1) {
      g.lineWidth = 2.6; g.strokeStyle = `rgba(255,255,255,${0.85 * (1 - sp)})`;
      g.shadowColor = hexA(accent, 0.9); g.shadowBlur = 22;
      const w = TAU * 0.16;
      g.beginPath(); g.arc(C.x, C.y, R, a0 + TAU * sp - w, a0 + TAU * sp); g.stroke();
    }
    g.lineWidth = 1.4 + 2.2 * pulse; g.strokeStyle = hexA(accent, 0.55 + 0.35 * pulse);
    g.shadowColor = hexA(accent, 0.9); g.shadowBlur = 16 + 22 * pulse;
    g.beginPath(); g.arc(C.x, C.y, R, 0, TAU); g.stroke();
    g.shadowColor = 'transparent';
    // ticks outside the ring, only once sealed
    g.lineWidth = 1;
    for (let i = 0; i < 64; i++) {
      const ang = a0 + i * TAU / 64, on = i % 8 === 0;
      g.strokeStyle = `rgba(255,255,255,${(on ? 0.16 : 0.07) * seal})`;
      const r0 = R + 12, r1 = R + 12 + (on ? 9 : 5);
      g.beginPath();
      g.moveTo(C.x + Math.cos(ang) * r0, C.y + Math.sin(ang) * r0);
      g.lineTo(C.x + Math.cos(ang) * r1, C.y + Math.sin(ang) * r1);
      g.stroke();
    }
  }
  g.restore();
}

// ── boundary hit ripple ───────────────────────────────────────
function ripple(g, row, t, t0) {
  const p = seg(t, t0 - 0.03, t0 + 0.42);
  if (p <= 0 || p >= 1) return;
  const dy = ROW[row] + CH / 2 - C.y, a = Math.atan2(dy, C.x + Math.sqrt(Math.max(40, R * R - dy * dy)) - C.x);
  const accent = E.PAL.accent;
  g.save();
  g.lineWidth = 5 * (1 - p);
  g.strokeStyle = `rgba(255,255,255,${0.9 * (1 - p)})`;
  g.shadowColor = hexA(accent, 0.95); g.shadowBlur = 20;
  const w = 0.12 + 0.12 * p;
  g.beginPath(); g.arc(C.x, C.y, R, a - w, a + w); g.stroke();
  g.shadowColor = 'transparent';
  g.globalAlpha *= 1 - p; g.lineWidth = 1;
  g.strokeStyle = hexA(accent, 0.5);
  g.beginPath(); g.arc(C.x, C.y, R + 18 * p, a - w * 1.4, a + w * 1.4); g.stroke();
  g.restore();
}

// ── frame ─────────────────────────────────────────────────────
function draw(g, t) {
  const seal = seg(t, T.seal[0], T.seal[1]);
  const dim = seg(t, T.dim[0], T.dim[1]);
  const push = 1 + 0.028 * eio(seg(t, 11.0, T.dur - 0.4));

  E.bg(g, { lift: 1, cool: 1, dark: 0.05 });
  g.save();
  g.translate(W / 2, H / 2); g.scale(push, push); g.translate(-W / 2, -H / 2);

  E.grid(g, { ox: C.x, oy: C.y, module: 48, alpha: 1 - 0.55 * dim });

  // ── outside dimming after the seal
  if (dim > 0) {
    g.save();
    g.beginPath(); g.rect(0, 0, W, H); g.arc(C.x, C.y, R + 1, 0, TAU, true);
    g.fillStyle = `rgba(6,7,10,${0.62 * dim})`; g.fill('evenodd');
    g.restore();
  }

  ring(g, ss(seg(t, T.ringIn[0], T.ringIn[1])), seal, t);

  // ── header
  txt(g, 'GAME TUNER  ·  PERMISSION SCOPE', 96, 84, MONO(13, 400), E.PAL.mute, { ls: 4 });
  txt(g, '可写范围', 96, 122, CJK(26, 500), E.PAL.text);
  const topLp = seg(t, T.hit[0], T.hit[0] + 0.5) * (1 - seg(t, T.seal[0], T.seal[0] + 0.5));
  if (topLp > 0) txt(g, '未学习 · 拒绝', LX, 116, CJK(17, 400), hexA(E.PAL.red, 0.78 * topLp), { ls: 1 });

  // ── outside chips
  const hits = [];
  for (let i = 0; i < 6; i++) {
    const d = KEYS[i];
    const inP = eo(seg(t, T.chipIn + i * T.chipStep, T.chipIn + i * T.chipStep + 0.45));
    const a = inP * (d.learn ? 1 : 1 - dim * 0.94);
    if (a <= 0.01) continue;

    if (d.learn) {
      const fly = i === 0 ? T.fly1 : T.fly2;
      const lit = i === 0 ? seg(t, T.lit1, T.lit1 + 0.3) : seg(t, T.lit2, T.lit2 + 0.3);
      const fp = eio(seg(t, fly[0], fly[1]));
      if (fp <= 0) {
        rowChip(g, i, t, { alpha: a, lit: lit * (1 - fp), dx: (1 - inP) * 90 });
      } else {
        // flight: a shallow arc from the row to its slot inside the circle
        const p0 = { x: LX, y: ROW[i] }, p1 = { x: LX - 130, y: ROW[i] - 72 }, p2 = { x: C.x - 151, y: INSIDE_Y[i] - 23 };
        const u = 1 - fp;
        const bx = u * u * p0.x + 2 * u * fp * p1.x + fp * fp * p2.x;
        const by = u * u * p0.y + 2 * u * fp * p1.y + fp * fp * p2.y;
        // trailing streak
        g.save(); g.globalAlpha *= 0.5 * Math.sin(fp * Math.PI);
        g.strokeStyle = hexA(E.PAL.accent, 0.4); g.lineWidth = 2;
        g.beginPath(); g.moveTo(bx + 40, by + 26); g.lineTo(bx + 190, by + 26); g.stroke();
        g.restore();
        const w = 302, h = 46;
        token(g, i, bx, by + 8, w, h, { alpha: a, scale: 1 + 0.06 * Math.sin(fp * Math.PI), lit });
        // landing flash, only around the landing frame
        if (t > fly[1] - 0.06) {
          const fl = 1 - seg(t, fly[1] - 0.06, fly[1] + 0.18);
          if (fl > 0) {
            g.save(); g.globalAlpha *= fl * 0.55;
            g.strokeStyle = hexA(E.PAL.accent, 0.7); g.lineWidth = 2;
            E.rr(g, C.x - 165, INSIDE_Y[i] - 37, 330, 74, 18); g.stroke();
            g.restore();
          }
        }
      }
      continue;
    }

    // unlearned: approach, bounce off the boundary, dim out
    const h0 = T.hit[i - 2];
    const cx = contactX(i) - 0;
    let dx = (1 - inP) * 90, sq = 0, fl = 0, mute = 0;
    if (t > h0 - 0.42) {
      const ap = eio(seg(t, h0 - 0.42, h0));
      dx = lerp(0, cx - LX - 4, ap);
      if (t >= h0) {
        const hold = 0.10;                                   // pressed against the boundary before it is thrown back
        const rp = seg(t, h0 + hold, h0 + hold + 0.55);
        dx = lerp(cx - LX - 4, 26, back(rp, 1.5));
        sq = t < h0 + hold ? 0.92 : Math.max(0, 0.92 * (1 - rp * 2.2));
        fl = Math.max(0, 1 - seg(t, h0, h0 + 0.05));
        mute = seg(t, h0 + 0.06, h0 + 0.34);
      }
    }
    rowChip(g, i, t, { alpha: a, dx, mute, squash: sq, flash: fl, lit: 0 });

    if (t >= h0) {
      hits.push(i);
      const lp = seg(t, h0 + 0.1, h0 + 0.3) * (1 - seg(t, h0 + 1.0, h0 + 1.4)) * (1 - dim);
      if (lp > 0) {
        // a small red stamp attached to the row, outside the panel so it never collides with the value
        const bx = LX + LW + 14, by = ROW[i] + 18, bw = 58, bh = 26;
        g.save(); g.globalAlpha *= lp;
        g.fillStyle = hexA(E.PAL.red, 0.12); E.rr(g, bx, by, bw, bh, 8); g.fill();
        g.strokeStyle = hexA(E.PAL.red, 0.45); g.lineWidth = 1; E.rr(g, bx + 0.5, by + 0.5, bw - 1, bh - 1, 8); g.stroke();
        g.restore();
        txt(g, '拒绝', bx + bw / 2, by + 18, CJK(13, 500), hexA(E.PAL.red, 0.95 * lp), { align: 'center', ls: 1 });
      }
    }
  }

  // ── contact light, drawn last so the boundary stays visible where a row presses against it
  for (const i of hits) ripple(g, i, t, T.hit[i - 2]);

  // ── inside tokens (resting state after each flight)
  for (let i = 0; i < 2; i++) {
    const fly = i === 0 ? T.fly1 : T.fly2;
    if (t < fly[1]) continue;
    const p = seg(t, fly[1], fly[1] + 0.45);
    const a = 1 - dim * 0;
    token(g, i, C.x - 151, INSIDE_Y[i] - 23, 302, 46, { alpha: eo(p), lit: 1, scale: lerp(1.12, 1, eo(p)) });
  }

  // ── legend inside the circle
  const lp = seg(t, T.fly1[1] + 0.1, T.fly1[1] + 0.7);
  if (lp > 0) {
    txt(g, '已学习 · 未被拒绝 · 可写', C.x, 668, CJK(19, 500), hexA(E.PAL.accent, 0.92 * eo(lp)), { align: 'center', ls: 1.5 });
  }

  // ── seal label outside
  if (seal > 0.4) {
    const a = seg(seal, 0.4, 1);
    txt(g, 'OUT OF SCOPE · 未学习', LX, 806, MONO(13, 400), E.PAL.mute, { ls: 3, alpha: a });
  }

  g.restore();
  E.vignette(g, 0.42);
}

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
await Promise.all([
  ...[300, 400, 500, 600, 700].flatMap(w => [`${w} 40px Inter`, `${w} 40px JBMono`]).map(f => document.fonts.load(f)),
  document.fonts.load('500 24px "Noto Sans SC"').catch(() => {}),
]);

window.DUR = T.dur;
window.render = t => draw(ctx, t);
window.READY = true;
