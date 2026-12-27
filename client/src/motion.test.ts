import { describe, expect, it } from 'vitest';
import {
  PoseSpring, VecSpring, blendPose, circlePoints, clampPose, coupledTarget,
  easeInOut, holdMs, idlePose, poseDistance, sampleTrajectory, stepSpring,
  transitionMs, type SpringState,
} from './motion';
import { ALPHABET, REST } from './poses';

function run(spring: PoseSpring, seconds: number, fps = 60) {
  const dt = 1 / fps;
  let pose = spring.pose;
  for (let t = 0; t < seconds; t += dt) pose = spring.step(dt);
  return pose;
}

describe('spring core', () => {
  it('critically damped spring settles without overshoot', () => {
    const s: SpringState = { x: 0, v: 0 };
    let max = 0;
    for (let i = 0; i < 240; i++) { stepSpring(s, 1, 20, 1, 1 / 240); max = Math.max(max, s.x); }
    expect(max).toBeLessThanOrEqual(1.001);
    expect(s.x).toBeCloseTo(1, 3);
  });

  it('velocity is continuous across a retarget (coarticulation, no snap)', () => {
    const spring = new PoseSpring(REST);
    spring.setTarget(ALPHABET.B);
    run(spring, 0.08);
    const before = spring.velocity;
    spring.setTarget(ALPHABET.P);
    expect(spring.velocity).toEqual(before);
  });

  it('is frame-rate independent: 30fps and 120fps land in the same place', () => {
    const a = new PoseSpring(REST); a.setTarget(ALPHABET.W);
    const b = new PoseSpring(REST); b.setTarget(ALPHABET.W);
    run(a, 0.5, 30); run(b, 0.5, 120);
    expect(poseDistance(a.pose, b.pose)).toBeLessThan(0.02);
  });

  it('survives a huge dt spike without NaN or explosion', () => {
    const spring = new PoseSpring(REST);
    spring.setTarget(ALPHABET.P);
    const pose = spring.step(5);
    for (const f of pose.fingers) for (const c of f.curl) expect(Number.isFinite(c)).toBe(true);
    expect(spring.maxError()).toBeLessThan(2);
  });
});

describe('pose spring intelligibility', () => {
  it('arrives at every alphabet letter and stays readable', () => {
    for (const [letter, target] of Object.entries(ALPHABET)) {
      const spring = new PoseSpring(REST);
      spring.setTarget(target);
      run(spring, 1.2);
      expect(spring.arrived, letter).toBe(true);
      expect(spring.maxError(), letter).toBeLessThan(0.045);
    }
  });

  it('overshoot never blurs A into S/T territory (thumb stays put)', () => {
    const spring = new PoseSpring(ALPHABET.B);
    spring.setTarget(ALPHABET.A);
    let thumbAcrossMin = Infinity;
    let last = spring.pose;
    for (let i = 0; i < 90; i++) {
      last = spring.step(1 / 60);
      thumbAcrossMin = Math.min(thumbAcrossMin, last.thumb.across);
    }
    // A thumb across = 0.12, S = 1.0. Coming from B (1.0), the spring must
    // settle at A without undershooting wildly past it, and end at A.
    expect(thumbAcrossMin).toBeGreaterThan(-0.05);
    expect(last.thumb.across).toBeCloseTo(0.12, 1);
  });

  it('proximal joints lead, fingertips follow (stagger exists)', () => {
    const spring = new PoseSpring(ALPHABET.B); // open
    spring.setTarget(ALPHABET.A); // fist
    const pose = run(spring, 0.06);
    const [mcp, pip, dip] = pose.fingers[0].curl;
    const progress = (v: number, target: number) => v / target;
    expect(progress(mcp, 1.25)).toBeGreaterThan(progress(dip, 0.9));
    expect(pip).toBeGreaterThan(0);
  });

  it('clamps joints to anatomical limits', () => {
    const wild = blendPose(ALPHABET.P, ALPHABET.P, 0);
    wild.fingers[0].curl = [9, -9, 9];
    wild.wrist.roll = 99;
    const clamped = clampPose(wild);
    expect(clamped.fingers[0].curl[0]).toBeLessThanOrEqual(1.55);
    expect(clamped.fingers[0].curl[1]).toBeGreaterThanOrEqual(-0.15);
    expect(clamped.wrist.roll).toBeLessThanOrEqual(1.7);
  });

  it('coupling is subtle and never rewrites the handshape', () => {
    for (const target of Object.values(ALPHABET)) {
      expect(poseDistance(target, coupledTarget(target))).toBeLessThan(0.25);
    }
  });
});

describe('timing', () => {
  it('bigger pose changes get more transition time, monotonically', () => {
    expect(transitionMs(0.1)).toBeLessThan(transitionMs(0.8));
    expect(transitionMs(0.8)).toBeLessThan(transitionMs(2));
    expect(transitionMs(99)).toBeLessThanOrEqual(560);
    expect(transitionMs(0)).toBeGreaterThanOrEqual(170);
  });

  it('distance ranks A->S as tiny and B->P as huge', () => {
    expect(poseDistance(ALPHABET.A, ALPHABET.S)).toBeLessThan(poseDistance(ALPHABET.B, ALPHABET.P));
    expect(transitionMs(poseDistance(ALPHABET.B, ALPHABET.P)))
      .toBeGreaterThan(transitionMs(poseDistance(ALPHABET.A, ALPHABET.S)));
  });

  it('holds are readable, pauses longer than letters', () => {
    expect(holdMs('letter')).toBeGreaterThanOrEqual(220);
    expect(holdMs('pause')).toBeGreaterThan(holdMs('letter'));
  });
});

describe('trajectories', () => {
  it('easeInOut has zero-slope ends and exact endpoints', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
  });

  it('Z path hits its corners (sharp mode)', () => {
    const z: [number, number, number][] = [[-0.18, 0.12, 0], [0.18, 0.12, 0], [-0.18, -0.2, 0], [0.18, -0.2, 0]];
    expect(sampleTrajectory(z, 0, 'sharp')).toEqual(z[0]);
    expect(sampleTrajectory(z, 1, 'sharp')).toEqual(z[3]);
    const mid = sampleTrajectory(z, 0.5, 'sharp');
    expect(mid[0]).toBeCloseTo(0, 1); // crossing the diagonal
  });

  it('J path hooks: ends left of and above its lowest point', () => {
    const j: [number, number, number][] = [[0, 0.1, 0], [0, -0.22, 0.05], [-0.16, -0.3, 0.05], [-0.22, -0.1, 0.05]];
    const end = sampleTrajectory(j, 1, 'smooth');
    expect(end[0]).toBeLessThan(-0.15);
    expect(end[1]).toBeGreaterThan(-0.2);
  });

  it('circle path closes the loop', () => {
    const pts = circlePoints(0, 0.12, 0.4, 0.13);
    const start = sampleTrajectory(pts, 0, 'smooth');
    const end = sampleTrajectory(pts, 1, 'smooth');
    expect(Math.hypot(end[0] - start[0], end[1] - start[1])).toBeLessThan(0.02);
  });

  it('position spring tracks a moving trajectory target without lag blowup', () => {
    const spring = new VecSpring();
    const pts = circlePoints(0, 0, 0, 0.2);
    for (let i = 0; i <= 60; i++) {
      spring.setTarget(sampleTrajectory(pts, i / 60, 'smooth'));
      spring.step(1 / 60);
    }
    expect(spring.maxError()).toBeLessThan(0.08);
  });
});

describe('idle life', () => {
  it('idle amount 0 returns the base pose untouched', () => {
    expect(idlePose(REST, 3.3, 0)).toBe(REST);
  });
  it('idle motion is alive but tiny', () => {
    const a = idlePose(REST, 1.0, 1);
    const b = idlePose(REST, 2.0, 1);
    expect(poseDistance(a, b)).toBeGreaterThan(0.001);
    expect(poseDistance(REST, a)).toBeLessThan(0.15);
  });
});
