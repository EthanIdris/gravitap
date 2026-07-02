(() => {
'use strict';

// ---------------------------------------------------------------- helpers
const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const rand = (lo, hi) => lo + Math.random() * (hi - lo);

// Palettes cycle as the player climbs — a visible "you're getting further" reward.
const PALETTES = [
  { accent: '#35F0D0', danger: '#FF3D81', star: '#FFC53D' },
  { accent: '#FFC53D', danger: '#FF3D81', star: '#35F0D0' },
  { accent: '#9D6BFF', danger: '#FF5A3C', star: '#4DFF88' },
  { accent: '#4DFF88', danger: '#FF3DC8', star: '#FFE066' },
  { accent: '#3D9BFF', danger: '#FF4D4D', star: '#FFC53D' },
];
const INK = '#EAF2FF';

// ---------------------------------------------------------------- DOM
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');
const el = id => document.getElementById(id);
const hud = el('hud'), scoreEl = el('score'), comboEl = el('combo');
const menu = el('menu'), over = el('over'), pauseEl = el('pause');
const menuBest = el('menuBest'), overBest = el('overBest');
const finalScore = el('finalScore'), newBest = el('newBest');
const soundBtn = el('soundBtn'), shareBtn = el('shareBtn');
const continueBtn = el('continueBtn'), removeAdsBtn = el('removeAdsBtn');
const restoreBtn = el('restoreBtn'), adsOwned = el('adsOwned'), skinsEl = el('skins');

// ---------------------------------------------------------------- state
const S = {
  mode: 'menu',            // menu | play | dead | paused
  t: 0,                    // seconds survived this run
  score: 0,
  best: +(localStorage.getItem('gravitap.best') || 0),
  streak: 0,
  deadAt: 0,
  shake: 0,
  continueUsed: false,
  shield: 0,               // seconds of post-continue invulnerability
};
let soundOn = localStorage.getItem('gravitap.sound') !== 'off';

// Skins: ball + trail colors, unlocked by best-score milestones. trail: null
// means "follow the palette accent" so the palette-shift reward stays visible.
const SKINS = [
  { id: 'comet', name: 'Comet', ball: '#EAF2FF', trail: null,      unlock: 0 },
  { id: 'ember', name: 'Ember', ball: '#FFB13D', trail: '#FF5A3C', unlock: 25 },
  { id: 'toxin', name: 'Toxin', ball: '#B6FF3D', trail: '#4DFF88', unlock: 75 },
  { id: 'ghost', name: 'Ghost', ball: '#9AA7FF', trail: '#6C7BFF', unlock: 150 },
  { id: 'nova',  name: 'Nova',  ball: '#FF3D81', trail: '#FFC53D', unlock: 300 },
];
let skinId = localStorage.getItem('gravitap.skin') || 'comet';
const skin = () => SKINS.find(s => s.id === skinId) || SKINS[0];

const ball = { a: 0, lane: 1, r: 0 };  // a = unwrapped angle (rad), lane: 0 inner / 1 outer
let obstacles = [], stars = [], parts = [], floats = [], trail = [];
let lastSpawnA = 0;
let bgStars = [];

// ---------------------------------------------------------------- geometry
const geo = { w: 0, h: 0, cx: 0, cy: 0, rIn: 0, rOut: 0, ballR: 0 };
const dpr = Math.min(window.devicePixelRatio || 1, 2);

function resize() {
  geo.w = innerWidth; geo.h = innerHeight;
  canvas.width = geo.w * dpr; canvas.height = geo.h * dpr;
  canvas.style.width = geo.w + 'px'; canvas.style.height = geo.h + 'px';
  geo.cx = geo.w / 2; geo.cy = geo.h / 2;
  const m = Math.min(geo.w, geo.h);
  geo.rOut = m * 0.36;
  geo.rIn = m * 0.23;
  geo.ballR = clamp(m * 0.022, 6, 12);
  bgStars = Array.from({ length: 70 }, () => ({
    x: Math.random() * geo.w, y: Math.random() * geo.h,
    r: rand(0.5, 1.8), ph: rand(0, TAU), sp: rand(0.5, 2),
  }));
  ball.r = laneR(ball.lane);
}
const laneR = lane => lane ? geo.rOut : geo.rIn;
addEventListener('resize', resize);
resize();

// ---------------------------------------------------------------- audio (synthesized — zero assets)
let AC = null;
function initAudio() {
  if (!AC) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (Ctor) AC = new Ctor();
  }
  if (AC && AC.state === 'suspended') AC.resume();
}
function beep(f0, f1, dur, type, vol) {
  if (!soundOn || !AC) return;
  const t0 = AC.currentTime;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t0);
  if (f1) o.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  o.connect(g).connect(AC.destination);
  o.start(t0); o.stop(t0 + dur + 0.02);
}
const sfx = {
  flip:    () => beep(240, 330, 0.06, 'square', 0.06),
  collect: () => beep(660, 990, 0.09, 'sine', 0.12),
  pass:    () => beep(180, 0, 0.03, 'sine', 0.035),
  close:   () => beep(880, 1320, 0.12, 'triangle', 0.1),
  death:   () => beep(220, 45, 0.4, 'sawtooth', 0.18),
};
function buzz(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch (e) {} }

// ---------------------------------------------------------------- difficulty
const omega = () => 1.7 + Math.min(1.6, S.t * 0.03);          // rad/s, caps ~3.3 at ~53s
const spawnGap = () => Math.max(0.85, 1.4 - S.t * 0.008);     // rad between entities
const obstacleArc = () => 0.3 + Math.min(0.18, S.t * 0.002);  // arcs grow slightly

// ---------------------------------------------------------------- spawning
function spawnEntities() {
  // Pop-in is pinned to the far side of the orbit (half a lap behind the ball's
  // visual position) so nothing ever materializes near the player, and old
  // entities (removed at d > 1.3) are long gone — no same-angle overlap.
  while (lastSpawnA < ball.a + TAU - Math.PI) {
    lastSpawnA += rand(spawnGap(), spawnGap() + 0.55);
    if (Math.random() < 0.7) spawnObstacle(lastSpawnA);
    else spawnStar(lastSpawnA);
  }
}
function spawnObstacle(a) {
  let lane = Math.random() < 0.5 ? 0 : 1;
  // Never wall off both lanes: obstacles within 0.65 rad must share a lane.
  for (const o of obstacles) {
    if (Math.abs(o.a - a) < 0.65 && o.lane !== lane) { lane = o.lane; break; }
  }
  obstacles.push({ a, lane, arc: obstacleArc(), passed: false, nearMissed: false });
}
function spawnStar(a) {
  let lane = Math.random() < 0.5 ? 0 : 1;
  for (const o of obstacles) {
    if (Math.abs(o.a - a) < 0.4 && o.lane === lane) { lane = 1 - lane; break; }
  }
  for (const o of obstacles) {
    if (Math.abs(o.a - a) < 0.4 && o.lane === lane) return; // both blocked, skip
  }
  stars.push({ a, lane, got: false, missed: false });
}

// ---------------------------------------------------------------- effects
function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, TAU), s = rand(speed * 0.3, speed);
    parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s,
                 life: rand(0.35, 0.7), max: 0.7, color, size: rand(1.5, 3.5) });
  }
}
function float(x, y, text, color) {
  floats.push({ x, y, text, color, life: 1 });
}
const ballX = () => geo.cx + Math.cos(ball.a) * ball.r;
const ballY = () => geo.cy + Math.sin(ball.a) * ball.r;

// ---------------------------------------------------------------- flow
function setOverlay(which) {
  for (const o of [menu, over, pauseEl]) o.classList.add('hidden');
  hud.classList.toggle('hidden', which !== null && which !== pauseEl);
  if (which) which.classList.remove('hidden');
  if (which === null) hud.classList.remove('hidden');
}

function startGame() {
  S.mode = 'play'; S.t = 0; S.score = 0; S.streak = 0; S.shake = 0;
  S.continueUsed = false; S.shield = 0;
  ball.a = 0; ball.lane = 1; ball.r = geo.rOut;
  obstacles = []; stars = []; parts = []; floats = []; trail = [];
  lastSpawnA = 2.5;
  scoreEl.textContent = '0'; comboEl.textContent = '';
  setOverlay(null);
}

function die() {
  S.mode = 'dead';
  S.deadAt = performance.now();
  S.shake = 1;
  sfx.death(); buzz(80);
  burst(ballX(), ballY(), palette().danger, 26, 260);
  burst(ballX(), ballY(), INK, 12, 180);
  const isBest = S.score > S.best;
  if (isBest) { S.best = S.score; localStorage.setItem('gravitap.best', S.best); }
  if (isBest) renderSkins();
  setTimeout(() => {
    if (S.mode !== 'dead') return;
    finalScore.textContent = S.score;
    overBest.textContent = S.best;
    newBest.classList.toggle('hidden', !isBest);
    shareBtn.textContent = 'SHARE SCORE';
    continueBtn.classList.toggle('hidden', S.continueUsed || !GravitapAds.isAvailable());
    continueBtn.textContent = GravitapStore.hasNoAds() ? 'CONTINUE — AD-FREE' : 'CONTINUE — WATCH AD';
    setOverlay(over);
  }, 450);
}

function doContinue() {
  // Same run, same score, same speed — but a clean track and a shield while
  // the player re-orients. Spawner refills from 2.5 rad ahead.
  obstacles = []; stars = []; parts = []; floats = [];
  lastSpawnA = ball.a + 2.5;
  S.shield = 2;
  S.mode = 'play';
  sfx.collect();
  setOverlay(null);
}

function flip() {
  const oldLane = ball.lane;
  ball.lane = 1 - ball.lane;
  sfx.flip(); buzz(12);
  // Near-miss: bailed off a lane with danger just ahead → reward the guts.
  for (const o of obstacles) {
    const ahead = o.a - ball.a;
    if (!o.nearMissed && o.lane === oldLane && ahead > 0 && ahead < 0.3) {
      o.nearMissed = true;
      S.score += 3;
      sfx.close();
      float(ballX(), ballY() - 24, 'CLOSE! +3', palette().danger);
    }
  }
}

const palette = () => PALETTES[Math.floor(S.score / 40) % PALETTES.length];

// ---------------------------------------------------------------- update
function update(dt) {
  if (S.mode === 'menu') {
    S.t += dt;
    ball.a += 1.1 * dt;
    ball.r += (geo.rOut - ball.r) * clamp(dt * 8, 0, 1);
    pushTrail();
    updateEffects(dt);
    return;
  }
  if (S.mode !== 'play' && S.mode !== 'dead') return;
  if (S.mode === 'dead') { updateEffects(dt); return; }

  S.t += dt;
  S.shield = Math.max(0, S.shield - dt);
  ball.a += omega() * dt;
  ball.r += (laneR(ball.lane) - ball.r) * clamp(dt * 14, 0, 1);
  pushTrail();
  spawnEntities();

  const laneGap = geo.rOut - geo.rIn;

  for (let i = obstacles.length - 1; i >= 0; i--) {
    const o = obstacles[i];
    const d = ball.a - o.a;
    const halfWidth = o.arc / 2 + geo.ballR * 0.85 / ball.r;
    // Radial band = arc half-thickness (0.8R) + ball radius, slightly forgiving.
    // Checked against the ball's real radius, so crossing the band mid-flip
    // while angularly inside the arc is a hit — no ghost clips.
    const bandHit = Math.abs(ball.r - laneR(o.lane)) < geo.ballR * 1.65;
    if (S.shield <= 0 && Math.abs(d) < halfWidth && bandHit) { die(); return; }
    if (!o.passed && d > halfWidth) {
      o.passed = true;
      S.score += 1;
      sfx.pass();
    }
    if (d > 1.3) obstacles.splice(i, 1);
  }

  for (let i = stars.length - 1; i >= 0; i--) {
    const s = stars[i];
    const d = ball.a - s.a;
    const onLane = Math.abs(ball.r - laneR(s.lane)) < laneGap * 0.45;
    if (!s.got && Math.abs(d) < 0.15 && onLane) {
      s.got = true;
      S.streak++;
      const mult = Math.min(S.streak, 5);
      const pts = 5 * mult;
      S.score += pts;
      sfx.collect(); buzz(8);
      const x = geo.cx + Math.cos(s.a) * laneR(s.lane);
      const y = geo.cy + Math.sin(s.a) * laneR(s.lane);
      burst(x, y, palette().star, 12, 180);
      float(x, y - 20, '+' + pts, palette().star);
      comboEl.textContent = S.streak >= 2 ? 'STREAK ×' + mult : '';
      stars.splice(i, 1);
      continue;
    }
    if (!s.got && !s.missed && d > 0.3) {
      s.missed = true;
      if (S.streak > 0) { S.streak = 0; comboEl.textContent = ''; }
    }
    if (d > 0.6) stars.splice(i, 1);
  }

  scoreEl.textContent = S.score;
  updateEffects(dt);
}

function pushTrail() {
  trail.push({ x: ballX(), y: ballY() });
  if (trail.length > 16) trail.shift();
}

function updateEffects(dt) {
  S.shake = Math.max(0, S.shake - dt * 2.2);
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vx *= 0.97; p.vy *= 0.97;
    p.life -= dt;
    if (p.life <= 0) parts.splice(i, 1);
  }
  for (let i = floats.length - 1; i >= 0; i--) {
    const f = floats[i];
    f.y -= 42 * dt;
    f.life -= dt * 1.1;
    if (f.life <= 0) floats.splice(i, 1);
  }
}

// ---------------------------------------------------------------- render
function draw(now) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, geo.w, geo.h);
  const pal = palette();

  if (S.shake > 0) {
    ctx.translate(rand(-1, 1) * S.shake * 9, rand(-1, 1) * S.shake * 9);
  }

  // starfield
  ctx.fillStyle = INK;
  for (const s of bgStars) {
    ctx.globalAlpha = 0.25 + 0.3 * Math.sin(now / 1000 * s.sp + s.ph);
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // orbit lanes
  ctx.strokeStyle = pal.accent;
  ctx.lineWidth = 1.5;
  ctx.globalAlpha = 0.18;
  for (const r of [geo.rIn, geo.rOut]) {
    ctx.beginPath(); ctx.arc(geo.cx, geo.cy, r, 0, TAU); ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // planet
  const pr = geo.rIn * 0.5 * (1 + 0.03 * Math.sin(now / 500));
  ctx.save();
  ctx.shadowColor = pal.accent; ctx.shadowBlur = 30;
  ctx.fillStyle = '#1B2450';
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, pr, 0, TAU); ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = pal.accent; ctx.globalAlpha = 0.5; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(geo.cx, geo.cy, pr, 0, TAU); ctx.stroke();
  ctx.restore();
  ctx.globalAlpha = 1;

  if (S.mode === 'play' || S.mode === 'dead' || S.mode === 'paused') {
    // obstacles
    ctx.save();
    ctx.strokeStyle = pal.danger;
    ctx.shadowColor = pal.danger; ctx.shadowBlur = 14;
    ctx.lineWidth = geo.ballR * 1.6;
    ctx.lineCap = 'round';
    for (const o of obstacles) {
      ctx.beginPath();
      ctx.arc(geo.cx, geo.cy, laneR(o.lane), o.a - o.arc / 2, o.a + o.arc / 2);
      ctx.stroke();
    }
    ctx.restore();

    // stars
    for (const s of stars) {
      const x = geo.cx + Math.cos(s.a) * laneR(s.lane);
      const y = geo.cy + Math.sin(s.a) * laneR(s.lane);
      drawStar(x, y, geo.ballR * (1 + 0.15 * Math.sin(now / 150)), now / 300 + s.a, pal.star);
    }
  }

  // trail
  for (let i = 0; i < trail.length; i++) {
    const k = i / trail.length;
    ctx.globalAlpha = k * 0.35;
    ctx.fillStyle = skin().trail || pal.accent;
    ctx.beginPath(); ctx.arc(trail[i].x, trail[i].y, geo.ballR * k * 0.8, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // ball (flickers while shielded after a continue)
  if (S.mode !== 'dead') {
    ctx.save();
    if (S.shield > 0) ctx.globalAlpha = 0.45 + 0.4 * Math.sin(now / 60);
    ctx.shadowColor = pal.accent; ctx.shadowBlur = 18;
    ctx.fillStyle = skin().ball;
    ctx.beginPath(); ctx.arc(ballX(), ballY(), geo.ballR, 0, TAU); ctx.fill();
    ctx.restore();
  }

  // particles
  for (const p of parts) {
    ctx.globalAlpha = p.life / p.max;
    ctx.fillStyle = p.color;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, TAU); ctx.fill();
  }
  ctx.globalAlpha = 1;

  // floating text
  ctx.textAlign = 'center';
  ctx.font = '700 16px "Segoe UI", system-ui, sans-serif';
  for (const f of floats) {
    ctx.globalAlpha = Math.max(0, f.life);
    ctx.fillStyle = f.color;
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;
}

function drawStar(x, y, r, rot, color) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(rot);
  ctx.fillStyle = color;
  ctx.shadowColor = color; ctx.shadowBlur = 12;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rr = i % 2 ? r * 0.45 : r;
    const a = i * Math.PI / 4;
    ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------- input
function primaryAction() {
  initAudio();
  if (S.mode === 'menu') startGame();
  else if (S.mode === 'play') flip();
  else if (S.mode === 'dead') {
    if (performance.now() - S.deadAt > 600 && !over.classList.contains('hidden')) startGame();
  } else if (S.mode === 'paused') {
    S.mode = 'play';
    setOverlay(null);
  }
}
document.addEventListener('pointerdown', e => {
  if (e.target.closest('button') || e.target.closest('#adSim')) return;
  primaryAction();
});
document.addEventListener('keydown', e => {
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); primaryAction(); }
});
document.addEventListener('contextmenu', e => e.preventDefault());

document.addEventListener('visibilitychange', () => {
  if (document.hidden && S.mode === 'play') {
    S.mode = 'paused';
    setOverlay(pauseEl);
  }
});

// ---------------------------------------------------------------- buttons
function renderSoundBtn() { soundBtn.textContent = soundOn ? 'SOUND ON' : 'SOUND OFF'; }
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  localStorage.setItem('gravitap.sound', soundOn ? 'on' : 'off');
  renderSoundBtn();
  initAudio();
  if (soundOn) sfx.collect();
});
shareBtn.addEventListener('click', async () => {
  const text = 'I scored ' + S.score + ' in GRAVITAP 🪐 One tap. Two orbits. No mercy. Can you beat me?';
  const url = location.href;
  if (navigator.share) {
    try { await navigator.share({ title: 'GRAVITAP', text, url }); } catch (e) {}
  } else {
    try {
      await navigator.clipboard.writeText(text + ' ' + url);
      shareBtn.textContent = 'COPIED!';
    } catch (e) {}
  }
});

continueBtn.addEventListener('click', () => {
  if (S.mode !== 'dead' || S.continueUsed) return;
  S.continueUsed = true;
  if (GravitapStore.hasNoAds()) { doContinue(); return; }
  over.classList.add('hidden');
  GravitapAds.showRewarded(doContinue, () => setOverlay(over));
});

// ---------------------------------------------------------------- skins & store UI
function renderSkins() {
  skinsEl.innerHTML = '';
  for (const s of SKINS) {
    const b = document.createElement('button');
    b.type = 'button';
    const unlocked = S.best >= s.unlock;
    b.className = 'skin' + (s.id === skinId ? ' sel' : '') + (unlocked ? '' : ' locked');
    b.title = unlocked ? s.name : s.name + ' — reach ' + s.unlock;
    if (unlocked) b.style.background = s.ball;
    else b.textContent = s.unlock;
    b.addEventListener('click', () => {
      if (S.best < s.unlock) return;
      skinId = s.id;
      localStorage.setItem('gravitap.skin', skinId);
      renderSkins();
    });
    skinsEl.appendChild(b);
  }
}

function renderStoreUI() {
  const owned = GravitapStore.hasNoAds();
  removeAdsBtn.classList.toggle('hidden', owned);
  restoreBtn.classList.toggle('hidden', owned);
  adsOwned.classList.toggle('hidden', !owned);
}
removeAdsBtn.addEventListener('click', () => {
  removeAdsBtn.textContent = 'PROCESSING…';
  GravitapStore.buyRemoveAds(() => renderStoreUI());
});
restoreBtn.addEventListener('click', () => {
  restoreBtn.textContent = 'CHECKING…';
  GravitapStore.restore(() => {
    restoreBtn.textContent = 'RESTORE PURCHASES';
    renderStoreUI();
  });
});

// ---------------------------------------------------------------- boot
menuBest.textContent = S.best;
renderSoundBtn();
renderSkins();
renderStoreUI();

let last = performance.now();
function frame(now) {
  // Some browsers resize the viewport without firing 'resize' (iOS URL bar, emulation).
  if (geo.w !== innerWidth || geo.h !== innerHeight) resize();
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  update(dt);
  draw(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

})();
