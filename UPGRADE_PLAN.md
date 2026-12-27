# HandSpeak — Robot Hand Movement Upgrade Plan

Status: IMPLEMENTED locally on branch `feat/smooth-realistic-hand` after explicit
user approval. Tests/build pass (see commit). No remote changes made — push/PR
only after user review.

## Audit (why movement looks bad)

### 1. One exponential filter for everything — `client/src/avatar.ts: Avatar.tick()`
```ts
const k = 1 - Math.exp(-dt / 0.075);
this.cur = lerpPose(this.cur, this.target, k);
this.curPos.lerp(this.targetPos, k);
```
- Velocity is maximal on frame 1 of every transition, then decays: no ease-in,
  no anticipation, no settle/overshoot. Every letter starts with a jerk.
- Same 75ms time constant for wrist, every finger joint, thumb, and hand
  position: big wrist rolls (G/H roll=1.35, P pitch=1.5 in `poses.ts`) and tiny
  DIP adjustments move at the same rate. Real hands: proximal joints lead,
  distal joints lag and follow through.
- Asymptotic approach never arrives; pose is always slightly short of target.

### 2. Hold time is eaten by transition — `Avatar.tick()` + `signLetters()`
- Letters hold 330ms, but the timer starts when the step starts, not when the
  pose is reached. ~95% arrival takes ~225ms (3 tau), leaving ~100ms of
  readable pose before the next target replaces it. Fingerspelling reads as
  continuous mush, especially similar letters (A/S/T, M/N).
- Hold is fixed regardless of pose distance: A->S (tiny) and B->P (huge wrist
  flip) get identical timing, so large moves are rushed, small moves stall.

### 3. No joint coupling, stagger, or limits — `lerpPose()`, `createHand().apply()`
- MCP/PIP/DIP interpolate simultaneously and linearly (Euler lerp). Fingers
  curl like hinges closing in sync instead of rolling fingertip-last.
- No anatomical coupling (PIP/DIP normally move together; ring/pinky drag
  middle finger slightly), no per-finger phase offset, no joint limits.
- `poses.ts`: `F()` is identical for all four fingers; shared `W0` wrist.
  Fist poses have zero per-finger variation, so hands look stamped, not posed.
- Thumb mapping in `apply()` is three linear terms with no opposition arc;
  `across` slides the thumb instead of rotating it around the palm.

### 4. Hand floats; arm never moves — `mkArm()` in `Avatar` constructor
- Shoulder/elbow rotations are set once. Signing-space motion only translates
  `rightWristFrame`, so the hand slides around detached from a frozen arm.
  No IK, no elbow/shoulder follow-through, no forearm pronation with wrist roll.
- Left hand is static `REST` with `scale.x = -1` (mirroring also flips normals/
  winding). Torso idle (sin bob) is uncorrelated with signing effort.

### 5. Motion paths cut corners — `signLetters()` J/Z, `signs.ts: circle()`
- J, Z, PLEASE/SORRY circles are piecewise target points chased by the
  exponential filter: corners are rounded unpredictably, speed varies with
  segment length, equal holds per segment. Z should be sharp; J should hook.
- Word signs are 2-4 keyframes with the same filter: HELLO/THANK-YOU are a
  fast start + long creep instead of an arc with a clear endpoint hold.

### 6. No tests for animation
- Tests exist for classifier/normalize/spell; nothing covers `lerpPose`,
  timing, or queue advancement. Queue start detection in `tick()`
  (`stepTimer < dt*1000 + 1`) is fragile at low frame rates.

## Upgrade plan (prioritized by visual impact)

### P0 — Motion core: critically-damped springs per joint group (biggest win)
- Replace exponential chase with per-channel spring-damper integration
  (semi-implicit Euler, substepped at fixed 240Hz for stability):
  position + velocity state for wrist (3), each finger joint (12), thumb (3),
  and hand position (3).
- Tuned stiffness/damping per group: wrist slower/heavier, MCP medium,
  PIP/DIP lighter with slight underdamping for follow-through settle.
- Velocity continuity across target changes = true coarticulation: the hand
  flows through letters instead of restarting motion each step.
- New pure module `client/src/motion.ts` (no Three.js) + unit tests:
  step response settles, no NaN at large dt, velocity continuous on retarget.

### P0 — Timing: transition + hold as separate phases
- Step duration = f(pose distance): clamp(180ms..520ms) scaled by max joint
  delta + wrist delta; hold (readable pose) starts after arrival threshold
  (e.g. max joint error < 0.03 rad) or transition budget, whichever first.
- Minimum readable hold ~220ms/letter at default speed; speed control scales
  both phases. Repeated letters get a small bounce/re-articulation dip so
  double letters (LL, EE) read as two letters, not one long hold.

### P1 — Finger articulation: stagger + coupling + limits
- Per-joint phase: MCP leads, PIP lags ~30-50ms, DIP lags PIP, via spring
  stiffness gradient (not timers). Curling and uncurling use different
  stiffness (extension slightly faster, as in real hands).
- Coupling: DIP target += 0.35 * PIP delta from rest; ring/pinky inherit
  15%/25% of middle-finger curl delta when their own target is a fist.
- Clamp all joints to anatomical ranges in `apply()`; add slight palm arch
  (finger base y-offset by curl) if mesh allows without remodel.
- Per-finger variation in `poses.ts` fist/curved helpers (index slightly less
  curled than pinky, etc.) — small numbers, large realism gain.

### P1 — Arm follows the hand
- Drive shoulder/elbow from hand target position with a simple 2-bone analytic
  IK (or damped look-at style approximation) so translation in signing space
  bends the elbow instead of detaching the wrist. Forearm roll follows wrist
  roll at ~40% gain with lag (spring), giving follow-through on G/H/P/Q.
- Torso/head micro-motion coupled to signing: slight lean toward hand side
  during large moves; idle breathing continues only at rest.

### P2 — Path signs as trajectories, not point-chasing
- J/Z/circles/word signs: Catmull-Rom (Z: polyline with corner dwell) sampled
  by arc length with ease-in-out per stroke; hand orientation follows path
  tangent slightly. Position spring tracks the moving trajectory target.

### P2 — Idle/rest life
- At REST: slow finger micro-flexion (per-finger phase), wrist sway, occasional
  weight shift; blends out within ~150ms when signing starts. Left hand gets
  subtle sympathetic motion instead of frozen mirror.

### P3 — Polish
- Thumb opposition arc (rotate CMC around palm normal as `across` rises).
- Face letter timing synced to arrival, not step start.
- `drawFace()` only on change/blink frames (perf, frees frame budget).

## Verification plan (once approved to run code)
- `npm test`, `npm run typecheck`, `npm run build` in client workspace.
- New `motion.test.ts`: spring settle time, overshoot bounds, retarget
  continuity, distance-based duration monotonicity, joint clamp.
- Visual: run dev server, screenshot REST / A / B / P / J-path / HELLO
  mid-transition and at hold; compare before/after. (Headless screenshot may
  not capture WebGL reliably — will state honestly if unverified visually.)
- Local feature branch commit only. No push, no PR, no remote change.

## Explicitly out of scope
- Classifier/recognition, UI redesign, two-handed signs, new word dictionary,
  pose re-authoring beyond per-finger variation in helpers.

## Addendum — user clarification (intelligibility + realism first)

Goal restated: typed text in -> continuous smooth signing a Deaf person can
understand. Priority order changes accordingly:

1. **Intelligibility over speed**: handshape accuracy, palm orientation,
   location in signing space, movement path, and readable holds come before
   fluidity tricks. Overshoot/settle must be small enough not to blur
   handshape contrasts (A/S/T, M/N, U/V/R). Arrival-synced face letter.
2. **Coarticulation**: velocity-continuous springs (P0 above) so letters flow
   like real fingerspelling, with re-articulation for double letters and
   brief REST/pause only between words, not between every letter.
3. **Visual realism within current assets**: current hand is boxes/spheres
   with flat MeshStandardMaterial (`createHand()` in avatar.ts) — no skin,
   no nails/knuckle creases, no palm/finger taper, no subsurface scattering.
   In-scope improvements: rounded/tapered finger segments (capsules/lathe),
   knuckle spheres, palm with thenar mound, skin-tone material options with
   roughness variation, softer key/fill lighting + shadows, tighter camera
   framing on signing space, remove glowing fingertips during signing
   (distracts from handshape) or make them subtle.
4. **Honest limit**: true hyper-realism needs a rigged, skinned hand/arm mesh
   (e.g. a licensed glTF hand with blendshapes/skin weights, PBR skin
   textures) retargeted to the pose dictionary — that is an asset
   acquisition + retargeting project, not a code tweak. The motion system
   (springs/timing/coupling/IK) built now carries over unchanged to such a
   mesh; only `createHand().apply()` mapping changes.
5. **Validation with Deaf users** is the real intelligibility test; automated
   checks can only verify timing/arrival/pose error. Recommend a small
   fingerspelling comprehension test (words at 3 speeds) before claiming
   understandability.
