/**
 * HANDSPEAK — whole-word sign tracks.
 *
 * Stylized approximations of common ASL words, authored as keyframes of
 * hand pose + position offset in signing space. Everything not in this
 * dictionary is fingerspelled letter-by-letter (the accurate channel).
 * Two-handed signs are intentionally out of v1 scope (see OWNER_MANUAL).
 *
 * Movement is a first-class part of a sign: keyframes may carry a `path`
 * (sampled by arc length with ease-in-out, see motion.ts) so circles stay
 * round, arcs stay arcs, and stroke speed doesn't depend on point spacing.
 */
import { ALPHABET, ILY, type HandPose } from './poses';
import { circlePoints, type Vec3 } from './motion';

export interface WordKeyframe {
  pose: HandPose;
  pos: Vec3;
  hold: number;
  /** Optional trajectory the hand travels during this keyframe. */
  path?: Vec3[];
  pathMode?: 'smooth' | 'sharp';
  /** Travel time for `path` (ms). Defaults from path length in avatar. */
  travel?: number;
}

const B = ALPHABET.B;
const A = ALPHABET.A;
const S = ALPHABET.S;
const U = ALPHABET.U;

export const WORD_SIGNS: Record<string, WordKeyframe[]> = {
  HELLO: [
    { pose: B, pos: [0.05, 0.62, 0.12], hold: 260 },
    // salute arc out and down, slight wrist wave at the end
    { pose: { ...B, wrist: { pitch: 0, yaw: 0, roll: 0.22 } }, pos: [0.3, 0.42, 0.45], hold: 340,
      path: [[0.05, 0.62, 0.12], [0.22, 0.66, 0.3], [0.34, 0.52, 0.45], [0.3, 0.42, 0.45]], travel: 520 },
  ],
  'THANK-YOU': [
    { pose: B, pos: [0, 0.45, 0.28], hold: 260 },
    { pose: B, pos: [0.12, 0.08, 0.55], hold: 360,
      path: [[0, 0.45, 0.28], [0.04, 0.3, 0.5], [0.1, 0.16, 0.57], [0.12, 0.08, 0.55]], travel: 540 },
  ],
  THANKS: [
    { pose: B, pos: [0, 0.45, 0.28], hold: 260 },
    { pose: B, pos: [0.12, 0.08, 0.55], hold: 360,
      path: [[0, 0.45, 0.28], [0.04, 0.3, 0.5], [0.1, 0.16, 0.57], [0.12, 0.08, 0.55]], travel: 540 },
  ],
  // Chest circles: one continuous round stroke, not six chased points.
  PLEASE: [
    { pose: B, pos: [0, 0.25, 0.4], hold: 200 },
    { pose: B, pos: [0, 0.25, 0.4], hold: 280, path: circlePoints(0, 0.12, 0.4, 0.13), travel: 950 },
  ],
  SORRY: [
    { pose: A, pos: [0, 0.25, 0.4], hold: 200 },
    { pose: A, pos: [0, 0.25, 0.4], hold: 280, path: circlePoints(0, 0.12, 0.4, 0.13), travel: 950 },
  ],
  YES: [
    { pose: S, pos: [0, 0.15, 0.1], hold: 170 },
    { pose: { ...S, wrist: { pitch: 0.55, yaw: 0, roll: 0 } }, pos: [0, 0.1, 0.15], hold: 170 },
    { pose: S, pos: [0, 0.15, 0.1], hold: 170 },
    { pose: { ...S, wrist: { pitch: 0.55, yaw: 0, roll: 0 } }, pos: [0, 0.1, 0.15], hold: 220 },
  ],
  NO: [
    { pose: U, pos: [0, 0.2, 0.15], hold: 150 },
    { pose: { ...U, fingers: [{ curl: [0.9, 1.1, 0.7] }, { curl: [0.9, 1.1, 0.7] }, U.fingers[2], U.fingers[3]] }, pos: [0, 0.2, 0.15], hold: 150 },
    { pose: U, pos: [0, 0.2, 0.15], hold: 150 },
    { pose: { ...U, fingers: [{ curl: [0.9, 1.1, 0.7] }, { curl: [0.9, 1.1, 0.7] }, U.fingers[2], U.fingers[3]] }, pos: [0, 0.2, 0.15], hold: 200 },
  ],
  ILY: [
    { pose: ILY, pos: [0, 0.2, 0.1], hold: 280 },
    { pose: { ...ILY, wrist: { pitch: 0, yaw: 0, roll: 0.18 } }, pos: [0.05, 0.22, 0.1], hold: 220 },
    { pose: { ...ILY, wrist: { pitch: 0, yaw: 0, roll: -0.18 } }, pos: [-0.05, 0.22, 0.1], hold: 220 },
    { pose: ILY, pos: [0, 0.2, 0.1], hold: 300 },
  ],
  GOOD: [
    { pose: B, pos: [0, 0.45, 0.25], hold: 240 },
    { pose: B, pos: [0, 0.0, 0.45], hold: 340,
      path: [[0, 0.45, 0.25], [0.02, 0.26, 0.44], [0, 0.1, 0.48], [0, 0.0, 0.45]], travel: 500 },
  ],
  BAD: [
    { pose: B, pos: [0, 0.45, 0.25], hold: 240 },
    { pose: { ...B, wrist: { pitch: 1.2, yaw: 0, roll: 0 } }, pos: [0, -0.05, 0.45], hold: 340,
      path: [[0, 0.45, 0.25], [0.02, 0.24, 0.44], [0, 0.05, 0.48], [0, -0.05, 0.45]], travel: 520 },
  ],
};

export const KNOWN_WORDS = Object.keys(WORD_SIGNS);
