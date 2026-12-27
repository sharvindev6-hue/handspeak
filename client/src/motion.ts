/**
 * HANDSPEAK — motion core (pure, no Three.js).
 *
 * Why this exists: the old avatar chased every target pose with one
 * exponential filter. Velocity was highest on the first frame, then decayed,
 * so every letter started with a jerk and never quite arrived. Real hands
 * accelerate, flow through, and settle — proximal joints lead, fingertips
 * follow through, and momentum carries across letter boundaries
 * (coarticulation).
 *
 * Model: one spring-damper per channel (wrist, every finger joint, thumb,
 * hand position), integrated semi-implicitly at a fixed 240 Hz substep so
 * behaviour is identical at any display refresh rate. Velocity is state,
 * so retargeting mid-flight is continuous — no restart, no snap.
 *
 * Intelligibility guardrails: damping is at/near critical for wrist and MCP
 * (the joints that define handshape contrasts like A/S/T, M/N, U/V/R), with
 * only a whisper of underdamping in PIP/DIP for fingertip follow-through.
 * Overshoot is bounded and tested, so settle can never blur a letter into
 * its neighbour.
 */
import type { HandPose } from './poses';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** Smoothstep ease — zero velocity at both ends, for trajectories/pauses. */
export function easeInOut(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

// ---------------------------------------------------------------- springs

export interface SpringState { x: number; v: number }

/**
 * One spring-damper step. omega = natural frequency (rad/s, higher = faster),
 * zeta = damping ratio (1 = critically damped, <1 = slight overshoot).
 * Semi-implicit Euler: stable and energy-sane at our substep rate.
 */
export function stepSpring(s: SpringState, target: number, omega: number, zeta: number, dt: number): void {
  const accel = omega * omega * (target - s.x) - 2 * zeta * omega * s.v;
  s.v += accel * dt;
  s.x += s.v * dt;
}

interface ChannelSpec { omega: number; zeta: number; /** extension (target < x) speed-up for curl channels */ extendBoost: number }

/**
 * Channel layout (24): wrist pitch/yaw/roll, then per finger
 * [mcp, pip, dip, spread, cross] x4, then thumb [curl, across, out].
 * MCP leads (fast, critical), PIP lags, DIP lags most with slight
 * underdamping — fingers roll closed fingertip-last and settle softly.
 */
const CHANNELS: ChannelSpec[] = [
  { omega: 15, zeta: 1.0, extendBoost: 1 },   // wrist pitch — heavy, no overshoot
  { omega: 15, zeta: 1.0, extendBoost: 1 },   // wrist yaw
  { omega: 14, zeta: 1.0, extendBoost: 1 },   // wrist roll
  ...Array.from({ length: 4 }, () => [
    { omega: 24, zeta: 1.0, extendBoost: 1.18 },  // MCP
    { omega: 19, zeta: 0.96, extendBoost: 1.15 }, // PIP
    { omega: 15.5, zeta: 0.9, extendBoost: 1.12 },// DIP
    { omega: 22, zeta: 1.0, extendBoost: 1 },     // spread
    { omega: 22, zeta: 1.0, extendBoost: 1 },     // cross
  ]).flat(),
  { omega: 20, zeta: 0.98, extendBoost: 1.12 }, // thumb curl
  { omega: 18, zeta: 1.0, extendBoost: 1 },     // thumb across (opposition)
  { omega: 19, zeta: 1.0, extendBoost: 1 },     // thumb out
];

export const POSE_CHANNELS = CHANNELS.length; // 26

export function poseToChannels(p: HandPose): number[] {
  const out = [p.wrist.pitch, p.wrist.yaw, p.wrist.roll];
  for (const f of p.fingers) out.push(f.curl[0], f.curl[1], f.curl[2], f.spread ?? 0, f.cross ?? 0);
  out.push(p.thumb.curl, p.thumb.across, p.thumb.out);
  return out;
}

export function channelsToPose(c: number[]): HandPose {
  const finger = (i: number) => ({
    curl: [c[3 + i * 5], c[4 + i * 5], c[5 + i * 5]] as [number, number, number],
    spread: c[6 + i * 5],
    cross: c[7 + i * 5],
  });
  return {
    wrist: { pitch: c[0], yaw: c[1], roll: c[2] },
    fingers: [finger(0), finger(1), finger(2), finger(3)],
    thumb: { curl: c[23], across: c[24], out: c[25] },
  };
}

/** Anatomical joint limits — springs may overshoot targets, never anatomy. */
const LIMITS: [number, number][] = [
  [-0.4, 1.75], [-1.1, 1.1], [-1.7, 1.7], // wrist
  ...Array.from({ length: 4 }, () => [
    [-0.25, 1.55], [-0.15, 1.75], [-0.15, 1.25], [-0.6, 0.6], [-0.15, 0.65],
  ] as [number, number][]).flat(),
  [-0.1, 1.25], [-0.1, 1.15], [-0.1, 1.15], // thumb
];

export function clampChannels(c: number[]): number[] {
  return c.map((v, i) => clamp(v, LIMITS[i][0], LIMITS[i][1]));
}
export function clampPose(p: HandPose): HandPose {
  return channelsToPose(clampChannels(poseToChannels(p)));
}

/**
 * Subtle anatomical coupling applied to targets (not authored poses):
 * DIP follows PIP a little, ring/pinky drag toward middle-finger curl.
 * Magnitudes are deliberately tiny — authored handshapes stay authoritative.
 */
export function coupledTarget(p: HandPose): HandPose {
  const c = poseToChannels(p);
  for (let f = 0; f < 4; f++) {
    const pip = 4 + f * 5, dip = 5 + f * 5;
    c[dip] += 0.1 * Math.max(0, c[pip] - 0.9); // deep PIP curl pulls DIP along
  }
  const midCurl = (c[8] + c[9]) / 2; // middle MCP+PIP
  for (const [f, gain] of [[2, 0.06], [3, 0.1]] as const) {
    const mcp = 3 + f * 5;
    if (c[mcp] > 0.7 && midCurl > 0.7) c[mcp] += gain * (midCurl - c[mcp]);
  }
  return channelsToPose(clampChannels(c));
}

const SUBSTEP = 1 / 240;

/** Spring-driven pose with velocity state — the coarticulation engine. */
export class PoseSpring {
  private state: SpringState[];
  private target: number[];
  private accumulator = 0;

  constructor(initial: HandPose) {
    const c = poseToChannels(initial);
    this.state = c.map((x) => ({ x, v: 0 }));
    this.target = [...c];
  }

  setTarget(p: HandPose) { this.target = poseToChannels(coupledTarget(p)); }
  snapTo(p: HandPose) {
    const c = poseToChannels(p);
    this.state = c.map((x) => ({ x, v: 0 }));
    this.target = [...c];
  }

  step(dt: number): HandPose {
    this.accumulator += Math.min(dt, 0.1);
    while (this.accumulator >= SUBSTEP) {
      this.accumulator -= SUBSTEP;
      for (let i = 0; i < POSE_CHANNELS; i++) {
        const spec = CHANNELS[i];
        const s = this.state[i];
        const omega = this.target[i] < s.x ? spec.omega * spec.extendBoost : spec.omega;
        stepSpring(s, this.target[i], omega, spec.zeta, SUBSTEP);
        const [lo, hi] = LIMITS[i];
        if (s.x < lo) { s.x = lo; s.v = Math.max(0, s.v); }
        if (s.x > hi) { s.x = hi; s.v = Math.min(0, s.v); }
      }
    }
    return this.pose;
  }

  get pose(): HandPose { return channelsToPose(this.state.map((s) => s.x)); }
  get velocity(): number[] { return this.state.map((s) => s.v); }

  /** Largest joint error vs target (rad) — arrival test for readable holds. */
  maxError(): number {
    let m = 0;
    for (let i = 0; i < POSE_CHANNELS; i++) m = Math.max(m, Math.abs(this.target[i] - this.state[i].x));
    return m;
  }
  maxSpeed(): number {
    let m = 0;
    for (const s of this.state) m = Math.max(m, Math.abs(s.v));
    return m;
  }
  /** Arrived = close enough that the handshape reads correctly. */
  get arrived(): boolean { return this.maxError() < 0.045; }
}

/** Spring-driven 3D position (signing-space location of the hand). */
export class VecSpring {
  private state: SpringState[];
  private target = [0, 0, 0];
  private accumulator = 0;
  constructor() { this.state = [0, 0, 0].map((x) => ({ x, v: 0 })); }
  setTarget(p: [number, number, number]) { this.target = [...p]; }
  snapTo(p: [number, number, number]) {
    this.state = p.map((x) => ({ x, v: 0 }));
    this.target = [...p];
  }
  step(dt: number): [number, number, number] {
    this.accumulator += Math.min(dt, 0.1);
    while (this.accumulator >= SUBSTEP) {
      this.accumulator -= SUBSTEP;
      for (let i = 0; i < 3; i++) stepSpring(this.state[i], this.target[i], 13, 1.0, SUBSTEP);
    }
    return this.value;
  }
  get value(): [number, number, number] {
    return [this.state[0].x, this.state[1].x, this.state[2].x];
  }
  get velocity(): [number, number, number] {
    return [this.state[0].v, this.state[1].v, this.state[2].v];
  }
  maxError(): number {
    return Math.max(...this.state.map((s, i) => Math.abs(this.target[i] - s.x)));
  }
}

// ---------------------------------------------------------------- timing

/** Weighted pose distance: wrist moves count extra (they read largest). */
export function poseDistance(a: HandPose, b: HandPose): number {
  const ca = poseToChannels(a), cb = poseToChannels(b);
  let sum = 0, max = 0;
  for (let i = 0; i < POSE_CHANNELS; i++) {
    const w = i < 3 ? 1.6 : 1;
    const d = Math.abs(ca[i] - cb[i]) * w;
    sum += d * d;
    max = Math.max(max, d);
  }
  return max + Math.sqrt(sum / POSE_CHANNELS);
}

/**
 * Transition budget from pose distance: tiny changes (A->S) stay snappy,
 * huge wrist flips (B->P) get time to travel instead of being rushed.
 */
export function transitionMs(distance: number): number {
  return clamp(150 + distance * 210, 170, 560);
}

/** Readable hold after arrival — the part a reader actually reads. */
export function holdMs(kind: 'letter' | 'word' | 'pause'): number {
  return kind === 'letter' ? 240 : kind === 'word' ? 300 : 380;
}

// ------------------------------------------------------------ trajectories

export type Vec3 = [number, number, number];

function dist3(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/**
 * Sample a path by arc length with ease-in-out, so speed is a property of
 * the stroke, not of how the author spaced the points.
 * mode 'smooth': Catmull-Rom through the points (J hook, circles, arcs).
 * mode 'sharp': straight segments with corner dwell (Z must stay sharp).
 */
export function sampleTrajectory(points: Vec3[], t: number, mode: 'smooth' | 'sharp' = 'smooth'): Vec3 {
  if (points.length === 0) return [0, 0, 0];
  if (points.length === 1) return [...points[0]];
  const eased = easeInOut(t);

  // Densify: smooth mode subdivides each span with Catmull-Rom.
  const dense: Vec3[] = [];
  if (mode === 'sharp') {
    dense.push(...points);
  } else {
    const at = (i: number) => points[clamp(i, 0, points.length - 1)];
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
      const steps = 16;
      for (let s = 0; s < steps; s++) {
        const u = s / steps, u2 = u * u, u3 = u2 * u;
        dense.push([0, 1, 2].map((k) => 0.5 * (
          2 * p1[k] + (-p0[k] + p2[k]) * u +
          (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2 +
          (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3
        )) as Vec3);
      }
    }
    dense.push(points[points.length - 1]);
  }

  const lengths = [0];
  for (let i = 1; i < dense.length; i++) lengths.push(lengths[i - 1] + dist3(dense[i - 1], dense[i]));
  const total = lengths[lengths.length - 1];
  if (total === 0) return [...points[0]];

  // Sharp mode: dwell briefly at interior corners by remapping arc length
  // with flat spots — approximated by easing within each segment instead.
  if (mode === 'sharp') {
    const segCount = points.length - 1;
    const scaled = eased * segCount;
    const seg = Math.min(segCount - 1, Math.floor(scaled));
    const local = easeInOut(clamp(scaled - seg, 0, 1));
    const a = points[seg], b = points[seg + 1];
    return [lerp(a[0], b[0], local), lerp(a[1], b[1], local), lerp(a[2], b[2], local)];
  }

  const want = eased * total;
  let i = 1;
  while (i < lengths.length - 1 && lengths[i] < want) i++;
  const segLen = lengths[i] - lengths[i - 1] || 1;
  const local = (want - lengths[i - 1]) / segLen;
  const a = dense[i - 1], b = dense[i];
  return [lerp(a[0], b[0], local), lerp(a[1], b[1], local), lerp(a[2], b[2], local)];
}

/** Circle path points for PLEASE/SORRY-style signs (closed loop). */
export function circlePoints(cx: number, cy: number, z: number, r: number, n = 10): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, z]);
  }
  return pts;
}

// ------------------------------------------------------------------- idle

/**
 * Living rest pose: slow per-finger micro-flexion + wrist sway.
 * Amplitude is tiny on purpose — life, not fidgeting. `amount` 0..1 blends
 * it out the moment signing starts.
 */
export function idlePose(base: HandPose, time: number, amount: number): HandPose {
  if (amount <= 0.001) return base;
  const c = poseToChannels(base);
  for (let f = 0; f < 4; f++) {
    const phase = time * 0.9 + f * 0.85;
    const flex = Math.sin(phase) * 0.035 * amount;
    c[3 + f * 5] += flex;
    c[4 + f * 5] += flex * 1.25;
    c[5 + f * 5] += flex * 0.8;
  }
  c[0] += Math.sin(time * 0.55) * 0.02 * amount; // wrist pitch sway
  c[2] += Math.sin(time * 0.42 + 1.3) * 0.025 * amount; // wrist roll sway
  c[24] += Math.sin(time * 0.7 + 0.6) * 0.03 * amount; // thumb drift
  return channelsToPose(clampChannels(c));
}

/** Blend two poses (used for re-articulation dips and word pauses). */
export function blendPose(a: HandPose, b: HandPose, t: number): HandPose {
  const ca = poseToChannels(a), cb = poseToChannels(b);
  return channelsToPose(ca.map((v, i) => lerp(v, cb[i], t)));
}
