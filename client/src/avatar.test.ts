import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createHand } from './avatar';
import { ALPHABET, REST } from './poses';

describe('procedural hand rig', () => {
  it('builds a detailed hand (palm, mounds, knuckles, nails, tapered fingers)', () => {
    const hand = createHand();
    let meshes = 0;
    hand.group.traverse((o) => { if (o instanceof THREE.Mesh) meshes++; });
    // palm + 2 mounds + wrist + 4 fingers x (3 segments + 3 knuckles + pad + nail)
    // + thumb x (2 segments + 2 knuckles + pad + nail)
    expect(meshes).toBeGreaterThanOrEqual(40);
  });

  it('applies every alphabet pose with finite transforms', () => {
    const hand = createHand();
    for (const pose of [...Object.values(ALPHABET), REST]) {
      hand.apply(pose);
      hand.group.updateMatrixWorld(true);
      hand.group.traverse((o) => {
        for (const v of [o.rotation.x, o.rotation.y, o.rotation.z, o.position.x, o.position.y, o.position.z]) {
          expect(Number.isFinite(v)).toBe(true);
        }
      });
    }
  });

  it('thumb opposition rotates the CMC, not just slides it', () => {
    const hand = createHand();
    hand.apply(ALPHABET.L); // thumb out
    const outY = hand.group.children.at(-1)!.rotation.y;
    hand.apply(ALPHABET.S); // thumb across palm
    const acrossY = hand.group.children.at(-1)!.rotation.y;
    expect(Math.abs(acrossY - outY)).toBeGreaterThan(0.4);
  });
});

describe('two-hand orientation (v2: no sideways hand)', () => {
  it('builds explicit mirrors: thumbs on opposite sides, no negative scale', () => {
    const right = createHand(-1); // dominant, thumb on -X (inward on screen right)
    const left = createHand(1);   // support, thumb on +X (inward on screen left)
    const thumbX = (h: ReturnType<typeof createHand>) => h.group.children.at(-1)!.position.x;
    expect(thumbX(right)).toBeLessThan(0);
    expect(thumbX(left)).toBeGreaterThan(0);
    for (const h of [right, left]) {
      h.group.traverse((o) => {
        expect(o.scale.x).toBeGreaterThan(0);
        expect(o.scale.y).toBeGreaterThan(0);
        expect(o.scale.z).toBeGreaterThan(0);
      });
    }
  });

  it('both hands apply every pose with finite transforms', () => {
    for (const side of [-1, 1] as const) {
      const hand = createHand(side);
      for (const pose of [...Object.values(ALPHABET), REST]) {
        hand.apply(pose);
        hand.group.updateMatrixWorld(true);
        hand.group.traverse((o) => {
          expect(Number.isFinite(o.rotation.z)).toBe(true);
          expect(Number.isFinite(o.position.x)).toBe(true);
        });
      }
    }
  });
});
