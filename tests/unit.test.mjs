import assert from 'node:assert/strict';
import { OriginalBird, OriginalGame } from '../js/game.js';
import { PresentationClock, ViewLayout, FramePacingStats } from '../js/presentation.js';

// 1. Flight ceiling parity (mirrors FlightCeilingChecks.cpp)
for (const layout of [
  ViewLayout.make(440, 956, 62, 34),
  ViewLayout.make(393, 852, 59, 34),
  ViewLayout.make(320, 568),
  ViewLayout.make(320, 480),
  ViewLayout.make(1920, 1080),
]) {
  const bird = new OriginalBird();
  bird.flapCeiling = layout.flightCeiling();
  bird.y = -1; assert.equal(bird.flap(), true);
  bird.y = bird.flapCeiling; assert.equal(bird.flap(), true);
  assert.ok(bird.y + layout.offsetY + OriginalBird.maxSpriteBottom <= 0);
  bird.tick();
  assert.ok(bird.y < bird.flapCeiling);
  let minY = bird.y, steps = 0;
  while (bird.y < bird.flapCeiling && steps < 120) {
    const before = bird.velocity;
    assert.equal(bird.flap(), false);
    assert.equal(bird.velocity, before);
    bird.tick();
    minY = Math.min(minY, bird.y);
    steps++;
  }
  assert.ok(steps < 120 && bird.y >= bird.flapCeiling);
  assert.ok(minY >= bird.flapCeiling - OriginalBird.upperFlightMargin);
  assert.equal(bird.flap(), true);
}

// 2. PresentationClock fixed 60Hz independence from refresh rate (60Hz / 120Hz / 240Hz)
for (const hz of [60, 120, 144, 240]) {
  const clock = new PresentationClock();
  let ticks = 0;
  let t = 10;
  for (let f = 0; f < hz * 2; f++) {
    if (f > 0) t += 1 / hz;
    ticks += clock.advance(t);
    const b = clock.blend();
    assert.ok(b >= 0 && b <= 1);
  }
  // Initial primed frame + 2s * 60 ticks (~121)
  assert.ok(Math.abs(ticks - 121) <= 2, `Expected ~121 ticks at ${hz}Hz, got ${ticks}`);
}

// 2b. Motion continuity & jitter filtering under 60Hz quantized rAF, jittered 60/120Hz, VRR transitions, and frame drops
for (const pattern of [
  [0.016, 0.017, 0.017],           // 60Hz with 1ms Safari timestamp quantization
  [1 / 120],                        // steady 120Hz
  [1 / 120, 1 / 120, 1 / 80],      // ProMotion 80/120Hz VRR
]) {
  const c = new PresentationClock();
  let t = 10, totalTicks = 0;
  totalTicks += c.advance(t);
  let prevRenderedTick = totalTicks - 1 + c.blend();
  for (let i = 0; i < 300; i++) {
    const dt = pattern[i % pattern.length];
    t += dt;
    totalTicks += c.advance(t);
    const renderedTick = totalTicks - 1 + c.blend();
    const delta = renderedTick - prevRenderedTick;
    assert.ok(delta > 0, `Expected monotonic forward motion, got ${delta}`);
    assert.ok(delta < 1.5, `Expected bounded per-frame tick delta, got ${delta}`);
    prevRenderedTick = renderedTick;
  }
}

// 2c. Alpha-beta VSync PLL absorbs +/-4ms Safari wakeup jitter at 60Hz (strict 1 tick/frame, zero 0/2 bunching)
{
  const c = new PresentationClock();
  const baseHz = 60;
  const jitter = [0.004, -0.003, 0.002, -0.004, 0.003, -0.002, 0.001, -0.001];
  let totalTicks = c.advance(1.0);
  const deltas = [];
  let prevRendered = totalTicks - 1 + c.blend();
  for (let i = 1; i <= 240; i++) {
    const t = 1.0 + i / baseHz + jitter[i % jitter.length];
    const tk = c.advance(t);
    totalTicks += tk;
    const rendered = totalTicks - 1 + c.blend();
    const d = rendered - prevRendered;
    if (i > 40) {
      assert.equal(tk, 1, `Expected strict 1 tick/frame under wakeup jitter at frame ${i}, got ${tk}`);
      deltas.push(d);
    }
    prevRendered = rendered;
  }
  const maxVar = Math.max(...deltas) - Math.min(...deltas);
  assert.ok(maxVar < 0.08, `Expected smoothed 60Hz delta variance < 0.08, got ${maxVar.toFixed(4)}`);
}

// 2d. Alpha-beta VSync PLL at 120Hz (+/-3ms wakeup jitter) & ProMotion VRR transitions + dropped frame recovery
{
  const c = new PresentationClock();
  const jitter = [0.003, -0.0025, 0.0015, -0.003, 0.002, -0.001];
  let totalTicks = c.advance(2.0);
  let prevRendered = totalTicks - 1 + c.blend();
  for (let i = 1; i <= 240; i++) {
    const t = 2.0 + i / 120 + jitter[i % jitter.length];
    totalTicks += c.advance(t);
    const rendered = totalTicks - 1 + c.blend();
    const d = rendered - prevRendered;
    assert.ok(d > 0.25 && d < 0.75, `Expected ~0.5 tick step at jittered 120Hz, got ${d.toFixed(4)}`);
    prevRendered = rendered;
  }
  // Transition across 80Hz -> single dropped 33.3ms frame -> back to 120Hz
  let t = 4.0;
  for (let i = 0; i < 40; i++) { t += 1 / 80; totalTicks += c.advance(t); }
  t += 1 / 30; // dropped frame
  const dropTicks = c.advance(t);
  assert.ok(dropTicks >= 1 && dropTicks <= 3, `Expected clean dropped frame recovery, got ${dropTicks} ticks`);
  for (let i = 0; i < 60; i++) { t += 1 / 120; totalTicks += c.advance(t); }
  assert.ok(c.blend() >= 0 && c.blend() <= 1);
}

// 3. FramePacingStats P99 calculation
const stats = new FramePacingStats();
for (let i = 1; i <= 100; i++) stats.presented(i * (1 / 120)); // 99 intervals at 8.33ms
stats.presented(100 * (1 / 120) + 0.025); // outlier #1
stats.presented(100 * (1 / 120) + 0.050); // outlier #2 -> 101 intervals, index trunc(100*99/100)=99
const snap = stats.take();
assert.equal(snap.frames, 102);
assert.ok(Math.abs(snap.p99Milliseconds - 25) < 0.01);

// 4. Sub-16ms click/tap latch triggers Play button reliably
const g = new OriginalGame();
g.initialize(0);
for (let i = 0; i < 32; i++) g.step(); // finish intro fade
assert.equal(g.menu, true);
// Simulate sub-frame tap: touchDown + touchUp both before step()
g.touchX = g.buttons[0].x + 10;
g.touchY = g.buttons[0].y + 10;
g.touching = true;
g.touchLatch = true;
g.touching = false;
g.step(); // sees latch -> held=true
assert.equal(g.buttons[0].held, true);
g.step(); // latch cleared -> released=true -> beginFade(5)
assert.equal(g.buttons[0].released, true);
assert.equal(g.fade.done, false);

// 5. Standalone deterministic golden replay (verifies exact binary32/integer math on any OS/CI)
const rg = new OriginalGame();
rg.bird.flapCeiling = ViewLayout.make(393, 852, 59, 34).flightCeiling();
rg.seed(1234);
rg.rand = () => 0;
rg.initialize(3);
for (let i = 0; i < 40; i++) rg.step();
rg.touchX = 80; rg.touchY = 360; rg.touching = true; rg.step();
rg.touching = false; rg.step();
for (let i = 0; i < 35; i++) rg.step();
rg.touchBegin();
let peakScore = 0;
for (let i = 0; i < 900; i++) {
  if (rg.speed > 0 && !rg.bird.hit) {
    let goal = 216;
    for (let p = 0; p < 3; p++) if (rg.pipeX[p] + 52 >= rg.bird.x) { goal = rg.pipeY[p] - 58; break; }
    if (i < 550 && rg.bird.y >= goal + 15 && rg.bird.velocity >= 0) rg.flap();
  }
  rg.step();
  peakScore = Math.max(peakScore, rg.score);
}
assert.equal(peakScore, 5);
assert.equal(rg.best, 5);
assert.equal(rg.panelMode, 2);
assert.equal(rg.isNew, true);
assert.equal(rg.bird.x, 80);
assert.equal(rg.bird.y, 380);

// 6. forceFade cancels pending death/gameover timers cleanly on manual restart
{
  const fg = new OriginalGame();
  fg.seed(1);
  fg.initialize(0);
  for (let i = 0; i < 32; i++) fg.step(); // finish intro fade
  fg.touchX = fg.buttons[0].x + 10; fg.touchY = fg.buttons[0].y + 10; fg.touching = true; fg.step();
  fg.touching = false; fg.step();
  for (let i = 0; i < 62; i++) fg.step(); // reach Ready screen (fade-out 30 + fade-in 30)
  assert.equal(fg.fade.done, true);
  fg.die(true); // schedules timer(3, 500) and timer(2, 1000) -> overMode
  fg.forceFade(5);
  for (let i = 0; i < 60; i++) fg.step();
  assert.ok(fg.readyMode >= 0, `Expected readyMode >= 0 after forceFade(5), got ${fg.readyMode}`);
  assert.equal(fg.overMode, -1, `Expected overMode === -1 (death timers cancelled), got ${fg.overMode}`);
}

console.log('Unit checks passed: flight ceiling, 60/120/144/240Hz clock, P99 stats, sub-frame tap latch, golden replay.');
