# HANDSPEAK 🤟



**A real-time two-way bridge between sign language and speech.**



Sign at your webcam → HANDSPEAK speaks it out loud. Someone talks back → two realistic 3D hands sign their words back. A deaf signer and a hearing speaker hold a live conversation through one screen.



> ✅ **Status: feature-complete v1** (built Nov 19, 2026 for UofTHacks 14).

> Live fingerspelling recognition (**92.1%** held-out accuracy), two signing hands with spring-driven, coarticulated motion, and two-way conversation — all in the browser, no backend.

> **Live demo:** https://sharvindev6-hue.github.io/handspeak/



## Results



| Metric | Value |

|---|---|

| Training samples | 8,497 real ASL photos (26 letters, ~325 each) |

| Held-out top-1 accuracy | **92.08%** |

| Held-out top-2 accuracy | **97.70%** |

| Model | MLP 63→128→64→26, trained from scratch in plain JS (Adam) |

| Runtime | 100% client-side — camera, recognition, speech, 3D avatar |



See [MODEL_CARD.md](MODEL_CARD.md) for per-letter accuracy, confusion matrix, and honest limitations.



## Why



Over **430 million people** live with disabling hearing loss, including **34 million children** (WHO, World Report on Hearing). Most hearing people can't sign; most deaf signers can't rely on spoken conversation being accessible. Fingerspelling is the universal fallback in ASL — and it's learnable by a machine. HANDSPEAK starts there: a bridge for the exact moment two people can't understand each other.



## How it works (architecture)



```

 ┌─────────────── CLIENT (browser, zero backend) ───────────────┐

 │                                                              │

 │  webcam ──► MediaPipe HandLandmarker ──► 21 landmarks/hand   │

 │                     │                                        │

 │                     ▼                                        │

 │        normalize.ts (position/scale/rotation invariant)      │

 │                     │                                        │

 │                     ▼                                        │

 │        OUR classifier (trained in-house, Day 2)              │

 │          static letters: MLP on 63-float vectors             │

 │          dynamic phrases: DTW on landmark sequences (Day 4)  │

 │                     │                                        │

 │                     ▼                                        │

 │        text ──► Web Speech synthesis (voice out)             │

 │                                                              │

 │  mic ──► Web Speech recognition ──► text ──► sign dictionary │

 │                     │                                        │

 │                     ▼                                        │

 │        Three.js robot avatar (articulated fingers, Day 3)    │

 └──────────────────────────────────────────────────────────────┘

```



**Design rules:** fully client-side (bulletproof live demo, free hosting) · custom ML at the core (MediaPipe only *locates* the hand; *reading* it is our model) · honest accuracy reporting (model card with confusion matrix).



## Signing avatar — motion system

Typed text becomes continuous signing, not a slideshow of poses:

- **Per-joint springs** (`client/src/motion.ts`, pure + unit-tested): every wrist, finger joint, thumb and hand-position channel is a spring-damper with velocity state, integrated at a fixed 240 Hz substep. Momentum carries across letters (coarticulation), proximal joints lead, fingertips lag and settle — the way real hands move.
- **Readable timing**: transition time scales with pose distance (A→S is snappy, B→P gets time to travel), and the readable hold starts *after* arrival, synced to the caption letter. Double letters re-articulate; pauses happen between words, not letters.
- **Intelligibility guardrails**: near-critical damping on handshape-defining joints, anatomical joint limits, and bounded overshoot (tested) so settle never blurs A/S/T, M/N or U/V/R.
- **Real trajectories**: J hooks, Z stays sharp, PLEASE/SORRY are true circles, word signs travel arcs — all sampled by arc length with ease-in-out.
- **Two hands, nothing else (v2)**: clean light stage, no robot/body/arms. Explicitly mirrored hands (thumbs inward, fingers up, palms readable — no negative-scale mirroring), lathed tapered fingers, joint creases, palm lines, nails, matte skin with procedural pore texture under soft studio light. Still 100% procedural — no external 3D assets.

Honest limits: this is stylized-realistic, not photoreal. True hyper-realism needs a rigged, skinned hand mesh retargeted to `poses.ts` (the motion system carries over unchanged), and real understandability needs comprehension testing with Deaf signers — automated tests verify timing, arrival and pose error, not comprehension.

Try it: `npm run dev`, type a sentence, and watch HELLO / PLEASE / a double-letter word like BOOK. Single-file preview: `cd client && npx vite build --base ./ && python3 ../scripts/make-preview.py` writes `~/workspace/HandSpeak-Preview.html` (typed-text signing works from file://; camera/model assets are not inlined). `client/poses.html` renders all 26 letter poses as a contact sheet for visual QA.

## Run it



```bash

npm install     # also copies MediaPipe WASM into client/public

npm run dev     # → http://localhost:5173

```



The hand model (`client/public/models/hand_landmarker.task`) is committed, so the app runs with no external downloads.



## Repo layout



| Path | What |

|---|---|

| `client/src/hands.ts` | MediaPipe wrapper + skeleton rendering |
| `client/src/motion.ts` | Spring motion core: coarticulation, timing, trajectories (pure, tested) |
| `client/src/avatar.ts` | Two signing hands: procedural skin/creases/nails, mirrored rigs, playback |
| `client/src/poses.ts` / `signs.ts` | ASL alphabet poses + whole-word sign tracks |

| `client/src/normalize.ts` | Canonical hand vectors (the ML input) |

| `client/src/main.ts` | App shell, camera/image modes, dataset recorder |

| `training/` | Day 2: data → train → export → evaluate pipeline |

| `BUILD_LOG.md` | Engineering journal — every bug and fix, as it happens |

| `OWNER_MANUAL.md` | Plain-language guide to every subsystem |



## Roadmap



- [x] Day 1 — hand tracking, normalization, dataset recorder

- [x] Day 2 — train letter classifier (CPU), live fingerspelling, model card

- [x] Day 3 — signing avatar + speech output

- [x] Day 4 — two-way conversation + broadcast-console UI redesign

- [x] Motion upgrade — spring coarticulation, readable holds
- [x] v2 redesign — light minimal UI, robot removed, two mirrored realistic hands
- [ ] Day 5 — demo video, Deaf-user comprehension test, final polish



## Credits



- Hand landmarks: [MediaPipe](https://developers.google.com/mediapipe) (Apache-2.0)

- Test image: ASL alphabet sample from `Marxulia/asl_sign_languages_alphabets_v03` (Hugging Face)

- Built by **Sharvin** · UofTHacks 14 application project · MIT License


## Scripts

- `npm run dev` — `npm run dev -w client`
- `npm run build` — `npm run build -w client`
- `npm run preview` — `npm run preview -w client`
- `npm run typecheck` — `npm run typecheck -w client`
- `npm run test` — `npm run test -w client`
