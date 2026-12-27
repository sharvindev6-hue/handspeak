/**
 * HANDSPEAK — two hands, nothing else.
 *
 * A clean signing stage: two articulated hands (3 joints x 4 fingers + an
 * opposing thumb) on a light studio background. No robot, no body, no face,
 * no arms — the hands are the whole picture, palms readable to camera,
 * thumbs inward, fingers up.
 *
 * Why v1 looked sideways/rubber: hands were mounted on rotated robot-arm
 * wrist frames (rotation.x = PI through shoulder/elbow rotations) and the
 * left hand was a negative-scale mirror, so one hand ended up rotated
 * sideways; glossy clearcoat skin under cyan/amber glow read as rubber.
 * v2 builds each hand explicitly mirrored (thumbSide), places them directly
 * in signing space, and shades skin matte with procedural pore texture,
 * palm lines, creases and nails under soft studio light.
 *
 * Movement (see motion.ts): per-joint spring-dampers with velocity state,
 * coarticulation across letters, readable hold after arrival, arc-length
 * path signs. Unchanged from v1 — only the presentation was rebuilt.
 *
 * Honest limit: procedural geometry, however carefully shaded, is not a
 * scanned photoreal hand. True hyper-realism needs a rigged, skinned glTF
 * hand with PBR skin textures retargeted to poses.ts; the motion system
 * carries over, only createHand().apply() mapping would change.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ALPHABET, REST, ILY, type HandPose } from './poses';
import { WORD_SIGNS } from './signs';
import {
  PoseSpring, VecSpring, blendPose, clamp, clampPose, holdMs, idlePose,
  poseDistance, sampleTrajectory, transitionMs, type Vec3,
} from './motion';

/** Procedural skin texture: fine pores + soft mottling, used as bump/roughness. */
function skinTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#808080';
  g.fillRect(0, 0, 512, 512);
  // soft large-scale mottling
  for (let i = 0; i < 900; i++) {
    const x = Math.random() * 512, y = Math.random() * 512, r = 12 + Math.random() * 46;
    const v = 118 + Math.floor(Math.random() * 22);
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${v},${v},${v},0.16)`);
    grad.addColorStop(1, 'rgba(128,128,128,0)');
    g.fillStyle = grad;
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  // pores / fine grain
  for (let i = 0; i < 26000; i++) {
    const v = 96 + Math.floor(Math.random() * 64);
    g.fillStyle = `rgba(${v},${v},${v},0.5)`;
    g.fillRect(Math.random() * 512, Math.random() * 512, 1.3, 1.3);
  }
  // faint fine lines (skin creasing grain)
  g.strokeStyle = 'rgba(104,104,104,0.18)';
  g.lineWidth = 1;
  for (let i = 0; i < 420; i++) {
    const x = Math.random() * 512, y = Math.random() * 512;
    const a = Math.random() * Math.PI, l = 6 + Math.random() * 16;
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  return tex;
}
const SKIN_TEX = skinTexture();

/**
 * Skin: warm medium tone, matte (roughness ~0.62), almost no clearcoat —
 * clearcoat + saturated rim light is what made v1 look like rubber.
 * Sheen gives a soft subsurface-like wrap at grazing angles.
 */
const SKIN = new THREE.MeshPhysicalMaterial({
  color: 0xa5683f, roughness: 0.58, metalness: 0.0,
  clearcoat: 0.04, clearcoatRoughness: 0.9,
  sheen: 0.5, sheenRoughness: 0.65, sheenColor: new THREE.Color(0xc98a5e),
  ...(SKIN_TEX ? { bumpMap: SKIN_TEX, bumpScale: 2.2 } : {}),
});
const SKIN_PALM = new THREE.MeshPhysicalMaterial({
  color: 0xaf764e, roughness: 0.62, metalness: 0.0,
  clearcoat: 0.03, clearcoatRoughness: 0.9,
  sheen: 0.5, sheenRoughness: 0.7, sheenColor: new THREE.Color(0xd19668),
  ...(SKIN_TEX ? { bumpMap: SKIN_TEX, bumpScale: 1.8 } : {}),
});
const CREASE = new THREE.MeshStandardMaterial({
  color: 0x7c4a2c, roughness: 0.85, transparent: true, opacity: 0.24,
});
const PALM_LINE = new THREE.MeshStandardMaterial({
  color: 0x7c4a2c, roughness: 0.9, transparent: true, opacity: 0.16,
});
const NAIL = new THREE.MeshPhysicalMaterial({
  color: 0xd9a98c, roughness: 0.42, metalness: 0.0, clearcoat: 0.35, clearcoatRoughness: 0.5,
});

const FINGER_LEN: [number, number, number][] = [
  [0.26, 0.18, 0.14], [0.29, 0.20, 0.14], [0.26, 0.18, 0.13], [0.20, 0.14, 0.11],
];
const FINGER_R: [number, number, number][] = [
  [0.053, 0.047, 0.041], [0.055, 0.049, 0.042], [0.052, 0.046, 0.040], [0.045, 0.040, 0.035],
];
/** Knuckle arc heights (index..pinky) — middle knuckle sits highest. */
const KNUCKLE_Y = [0.465, 0.50, 0.475, 0.42];
const SPREAD_DIR = [1, 0.35, -0.35, -1];
const NATURAL_FAN = [0.055, 0.018, -0.018, -0.055];

export interface HandRig {
  group: THREE.Group;
  apply: (p: HandPose) => void;
}

/**
 * One finger segment as a lathed, tapered form: fuller at the base,
 * narrowing to a rounded tip — not a uniform capsule tube.
 */
function segment(radius: number, length: number, mat: THREE.Material): THREE.Mesh {
  const pts: THREE.Vector2[] = [];
  const profile: [number, number][] = [
    [0.001, 0], [0.78, 0.004], [0.97, 0.10], [1.0, 0.30],
    [0.96, 0.62], [0.88, 0.86], [0.68, 0.97], [0.001, 1.0],
  ];
  for (const [r, y] of profile) pts.push(new THREE.Vector2(Math.max(0.001, r * radius), y * length));
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(pts, 28), mat);
  mesh.scale.z = 0.84; // fingers are oval in cross-section, flatter front-to-back
  mesh.castShadow = true;
  return mesh;
}

function ellipsoid(rx: number, ry: number, rz: number, mat: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 26), mat);
  mesh.scale.set(rx, ry, rz);
  mesh.castShadow = true;
  return mesh;
}

/** Thin crease ring around a joint — the detail that stops "rubber tube". */
function crease(radius: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.94, 0.0028, 8, 32, Math.PI), CREASE);
  mesh.rotation.x = Math.PI / 2;
  mesh.scale.set(1, 0.84, 1);
  return mesh;
}

/** Palm body: a sphere sculpted by vertex deformation — narrow wrist,
 *  wider knuckle end, flattened back, gently cupped palm side. */
function palmMesh(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(1, 48, 36);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const t = (y + 1) / 2; // 0 wrist -> 1 knuckles
    const width = 0.76 + 0.34 * Math.pow(t, 1.3); // taper toward wrist
    const nx = x * 0.27 * width;
    const ny = y * 0.365;
    let nz = z * 0.092 * (1 - 0.22 * Math.abs(x));
    if (z > 0) nz -= 0.018 * (1 - Math.abs(x)) * Math.sin(t * Math.PI); // palm cup
    pos.setXYZ(i, nx, ny, nz);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, SKIN_PALM);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Subtle palm lines (heart / head / life) as fine dark curves on the palm. */
function palmLines(thumbSide: 1 | -1): THREE.Group {
  const group = new THREE.Group();
  const lines: [number, number][][] = [
    [[-0.20, 0.40], [-0.06, 0.44], [0.10, 0.43], [0.21, 0.37]], // heart line
    [[-0.21, 0.26], [-0.05, 0.29], [0.12, 0.26], [0.20, 0.20]], // head line
    [[-0.19, 0.34], [-0.16, 0.16], [-0.10, -0.02], [-0.02, -0.16]], // life line (thumb side)
  ];
  for (const line of lines) {
    const pts = line.map(([x, y]) => new THREE.Vector3(
      thumbSide * x, y, 0.096 - Math.abs(x) * 0.10 - Math.max(0, 0.2 - y) * 0.03));
    const curve = new THREE.CatmullRomCurve3(pts);
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 32, 0.0026, 6), PALM_LINE);
    group.add(mesh);
  }
  return group;
}

/**
 * Build one articulated hand, palm facing +Z (camera), fingers +Y.
 * `thumbSide` = +1 puts the thumb on +X, -1 on -X. Geometry and every
 * mirrored rotation are built explicitly — no negative-scale mirroring,
 * which is what turned v1's left hand sideways.
 * Poses in poses.ts are authored for thumbSide = -1; apply() mirrors
 * yaw/roll/spread for the other hand so letters stay readable.
 */
export function createHand(thumbSide: 1 | -1 = -1): HandRig {
  const group = new THREE.Group(); // wrist frame
  const mirror = -thumbSide; // +1 for authored side, -1 for mirrored side

  const palm = palmMesh();
  palm.position.y = 0.20;
  group.add(palm);
  group.add(palmLines(thumbSide));
  // Thenar (thumb) and hypothenar mounds, same skin, softly blended forms.
  const thenar = ellipsoid(0.11, 0.19, 0.045, SKIN_PALM);
  thenar.position.set(thumbSide * 0.13, 0.10, 0.022);
  thenar.rotation.z = thumbSide * -0.42;
  group.add(thenar);
  // Short wrist tapering out of frame — a hand, not an arm.
  const wrist = segment(0.118, 0.90, SKIN);
  wrist.rotation.x = Math.PI;
  wrist.position.y = 0.02;
  wrist.scale.set(1.05, 1, 0.74);
  group.add(wrist);

  const fingerJoints: THREE.Group[][] = [];
  for (let f = 0; f < 4; f++) {
    const chain: THREE.Group[] = [];
    let parent: THREE.Group = group;
    for (let j = 0; j < 3; j++) {
      const joint = new THREE.Group();
      joint.position.set(
        j === 0 ? thumbSide * [0.185, 0.062, -0.062, -0.175][f] : 0,
        j === 0 ? KNUCKLE_Y[f] : FINGER_LEN[f][j - 1],
        0,
      );
      const len = FINGER_LEN[f][j];
      joint.add(segment(FINGER_R[f][j], len, SKIN));
      // Knuckle: subtle same-skin fullness + a crease ring at the joint.
      if (j > 0) {
        const knuckle = ellipsoid(FINGER_R[f][j] * 0.96, FINGER_R[f][j] * 0.85, FINGER_R[f][j] * 0.84, SKIN);
        joint.add(knuckle);
      }
      if (j > 0) { const c = crease(FINGER_R[f][j]); c.position.y = 0.012; joint.add(c); }
      if (j === 2) {
        const c = crease(FINGER_R[f][j] * 0.92); c.position.y = len * 0.55; joint.add(c);
        const pad = ellipsoid(FINGER_R[f][j] * 0.92, len * 0.42, FINGER_R[f][j] * 0.80, SKIN);
        pad.position.set(0, len - len * 0.34, FINGER_R[f][j] * 0.14);
        joint.add(pad);
        // Nail on the back (-Z) of the fingertip, with a pale free edge.
        const nail = ellipsoid(0.027, 0.042, 0.010, NAIL);
        nail.position.set(0, len - 0.042, -FINGER_R[f][j] * 0.86);
        nail.rotation.x = -0.30;
        joint.add(nail);
      }
      parent.add(joint);
      parent = joint;
      chain.push(joint);
    }
    fingerJoints.push(chain);
  }

  // Thumb: CMC (opposition) -> MCP -> IP, on the thumb side.
  const cmc = new THREE.Group();
  cmc.position.set(thumbSide * 0.20, 0.06, 0.04);
  cmc.rotation.order = 'YXZ';
  const thumbLens = [0.25, 0.20];
  const thumbR = [0.060, 0.052];
  const thumbJoints: THREE.Group[] = [cmc];
  let tParent: THREE.Group = cmc;
  for (let j = 0; j < 2; j++) {
    tParent.add(segment(thumbR[j], thumbLens[j], SKIN));
    const knuckle = ellipsoid(thumbR[j], thumbR[j] * 0.9, thumbR[j] * 0.88, SKIN);
    tParent.add(knuckle);
    if (j === 0) {
      const next = new THREE.Group();
      next.position.y = thumbLens[0];
      const c = crease(thumbR[1]); c.position.y = 0.012; next.add(c);
      tParent.add(next);
      tParent = next;
      thumbJoints.push(next);
    } else {
      const nail = ellipsoid(0.032, 0.046, 0.011, NAIL);
      nail.position.set(0, thumbLens[1] - 0.045, -thumbR[j] * 0.86);
      nail.rotation.x = -0.30;
      tParent.add(nail);
    }
  }
  group.add(cmc);

  const apply = (raw: HandPose) => {
    const p = clampPose(raw);
    group.rotation.set(p.wrist.pitch, mirror * p.wrist.yaw, mirror * p.wrist.roll);
    for (let f = 0; f < 4; f++) {
      const fp = p.fingers[f];
      const [mcp, pip, dip] = fingerJoints[f];
      mcp.rotation.x = fp.curl[0];
      mcp.rotation.z = mirror * (NATURAL_FAN[f] + (fp.spread ?? 0) * SPREAD_DIR[f] + (fp.cross ?? 0));
      const curlAvg = (fp.curl[0] + fp.curl[1]) / 2;
      mcp.position.z = clamp(curlAvg, 0, 1.4) * 0.022;
      mcp.position.y = KNUCKLE_Y[f] - clamp(curlAvg, 0, 1.4) * 0.012;
      pip.rotation.x = fp.curl[1];
      dip.rotation.x = fp.curl[2];
    }
    // Thumb opposition arc, mirrored per side: `across` rotates the CMC so
    // the thumb pad turns to face the fingers instead of sliding sideways.
    const t = p.thumb;
    cmc.rotation.y = thumbSide * (0.2 + t.across * 0.55);
    cmc.rotation.z = -thumbSide * (0.62 + t.out * 0.78 - t.across * 1.02);
    cmc.rotation.x = 0.12 + t.across * 0.42 - t.curl * 0.18;
    thumbJoints[1].rotation.x = t.curl * 0.95;
    thumbJoints[1].rotation.z = thumbSide * t.across * 0.22;
  };
  apply(REST);
  return { group, apply };
}


/**
 * Real-anatomy hand (MakeHuman/MPFB base mesh, CC0, extracted + rigged in
 * Blender): tapered fleshy fingers, knuckles, webbing, proper thumb.
 * Canonical glTF space: fingers +Y, palm +Z. Dominant = anatomical left
 * (thumb -X, inward on screen right); support = anatomical right (thumb +X).
 * Poses retarget by rotating each bone around hand-space axes from its rest
 * quaternion, so curl/spread/opposition mean the same as in poses.ts.
 */
const FINGER_NAMES = ['index', 'middle', 'ring', 'pinky'] as const;
export function createGlbHand(scene: THREE.Object3D, thumbSide: 1 | -1): HandRig {
  const group = new THREE.Group();
  group.add(scene);
  const bones = new Map<string, THREE.Bone>();
  const rest = new Map<string, THREE.Quaternion>();
  scene.traverse((o) => {
    if ((o as THREE.Bone).isBone) {
      bones.set(o.name, o as THREE.Bone);
      rest.set(o.name, o.quaternion.clone());
    }
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.frustumCulled = false;
      mesh.castShadow = true;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      const replaced = mats.map((m) => m.name === 'Nail'
        ? new THREE.MeshPhysicalMaterial({ color: 0xc79a82, roughness: 0.32, clearcoat: 0.35, clearcoatRoughness: 0.5 })
        : new THREE.MeshPhysicalMaterial({
            vertexColors: true, roughness: 0.62, metalness: 0,
            clearcoat: 0.05, clearcoatRoughness: 0.85,
            sheen: 0.45, sheenRoughness: 0.65, sheenColor: new THREE.Color(0xc98a5e),
            ...(SKIN_TEX ? { bumpMap: SKIN_TEX, bumpScale: 1.4 } : {}),
          }));
      mesh.material = Array.isArray(mesh.material) ? replaced : replaced[0];
    }
  });
  const mirror = -thumbSide;
  const tmpQ = new THREE.Quaternion();
  const parentQ = new THREE.Quaternion();
  const axisW = new THREE.Vector3();
  /** Rotate a bone around an axis given in hand-group space. */
  const rotate = (name: string, axis: THREE.Vector3, angle: number) => {
    const bone = bones.get(name);
    if (!bone || !angle) return;
    group.getWorldQuaternion(tmpQ);
    axisW.copy(axis).applyQuaternion(tmpQ).normalize();
    bone.updateWorldMatrix(true, false);
    bone.parent!.getWorldQuaternion(parentQ);
    const worldQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const desired = new THREE.Quaternion().setFromAxisAngle(axisW, angle).multiply(worldQ);
    bone.quaternion.copy(parentQ.invert().multiply(desired));
    bone.updateMatrixWorld(true);
  };
  const X = new THREE.Vector3(1, 0, 0);
  const Y = new THREE.Vector3(0, 1, 0);
  const Z = new THREE.Vector3(0, 0, 1);
  const apply = (raw: HandPose) => {
    const p = clampPose(raw);
    for (const [name, bone] of bones) bone.quaternion.copy(rest.get(name)!);
    group.rotation.set(p.wrist.pitch, mirror * p.wrist.yaw, mirror * p.wrist.roll);
    group.updateMatrixWorld(true);
    for (let f = 0; f < 4; f++) {
      const fp = p.fingers[f];
      const name = FINGER_NAMES[f];
      // MCP: spread (around palm normal) then curl (around across-palm axis).
      rotate(`${name}1`, Z, mirror * (NATURAL_FAN[f] * 0.45 + ((fp.spread ?? 0) - 0.10) * SPREAD_DIR[f] + (fp.cross ?? 0)));
      rotate(`${name}1`, X, fp.curl[0] * 1.0);
      rotate(`${name}2`, X, fp.curl[1] * 0.58);
      rotate(`${name}3`, X, fp.curl[2] * 0.48);
    }
    // Thumb: opposition turns the pad toward the fingers and brings it in
    // front of the palm; out extends it away; curl flexes the joints.
    const t = p.thumb;
    rotate('thumb1', Y, -thumbSide * (t.across * 0.35 - 0.12));
    rotate('thumb1', Z, -thumbSide * (t.out * 0.38 - t.across * 0.95 - t.curl * 0.25));
    rotate('thumb1', X, t.across * 0.18);
    rotate('thumb2', Z, thumbSide * t.curl * 0.45);
    rotate('thumb2', X, t.curl * 0.18);
    rotate('thumb3', Z, thumbSide * t.curl * 0.35);
  };
  apply(REST);
  return { group, apply };
}

async function loadGlbHand(url: string, thumbSide: 1 | -1): Promise<HandRig> {
  const gltf = await new GLTFLoader().loadAsync(url);
  return createGlbHand(gltf.scene, thumbSide);
}

/** Pose blend kept for compatibility; motion now lives in motion.ts. */
export function lerpPose(a: HandPose, b: HandPose, t: number): HandPose {
  return blendPose(a, b, t);
}

interface Step {
  pose: HandPose;
  pos: Vec3;
  hold: number;
  kind: 'letter' | 'word' | 'pause' | 'path';
  letter?: string;
  word?: string;
  path?: Vec3[];
  pathMode?: 'smooth' | 'sharp';
  travel?: number;
}

export interface AvatarEvents {
  onLetter?: (letter: string) => void;
  onWord?: (word: string) => void;
  onDone?: () => void;
}

export class Avatar {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  /** Dominant signing hand (screen right, thumb inward). */
  private rightHand: HandRig;
  /** Support hand (screen left, thumb inward), living rest pose. */
  private leftHand: HandRig;
  private dominantAnchor = new THREE.Group();
  private supportAnchor = new THREE.Group();
  private static DOMINANT_BASE = new THREE.Vector3(0.55, -0.55, 0);
  private static SUPPORT_BASE = new THREE.Vector3(-0.80, -0.72, -0.28);

  private poseSpring = new PoseSpring(REST);
  private posSpring = new VecSpring();
  private curPose: HandPose = REST;
  private queue: Step[] = [];
  private current: Step | null = null;
  private stepTimer = 0;
  private transitionBudget = 0;
  private holdStart = -1;
  private prevTargetPose: HandPose = REST;
  private prevTargetPos: Vec3 = [0, 0, 0];
  private idleAmount = 1;
  private events: AvatarEvents = {};
  private faceLetter = '';
  private clock = new THREE.Clock();
  private raf = 0;
  private disposed = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    // Image-based studio light for believable skin PBR, kept gentle.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.38;

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.1, 50);
    this.camera.position.set(0, 0.12, 3.45);
    this.camera.lookAt(0, 0.02, 0);

    // Soft studio lighting on a light background — no coloured glow.
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xe8ddd2, 0.55));
    const key = new THREE.DirectionalLight(0xfff1e2, 2.6);
    key.position.set(1.8, 3.2, 3.2);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -2; key.shadow.camera.right = 2;
    key.shadow.camera.top = 2; key.shadow.camera.bottom = -2;
    key.shadow.bias = -0.0003;
    key.shadow.radius = 6;
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xf2f6ff, 0.35);
    fill.position.set(-2.6, 1.2, 2.6);
    this.scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffffff, 0.7);
    rim.position.set(-1.5, 2.4, -2.5);
    this.scene.add(rim);

    // Two hands. Thumbs inward, fingers up, palms to camera.
    this.rightHand = createHand(-1);
    this.rightHand.group.scale.setScalar(1.12);
    this.dominantAnchor.position.copy(Avatar.DOMINANT_BASE);
    this.dominantAnchor.add(this.rightHand.group);
    this.scene.add(this.dominantAnchor);

    this.leftHand = createHand(1);
    this.leftHand.group.scale.setScalar(1.0);
    this.supportAnchor.position.copy(Avatar.SUPPORT_BASE);
    this.supportAnchor.rotation.z = 0.05;
    this.supportAnchor.add(this.leftHand.group);
    this.scene.add(this.supportAnchor);
    this.leftHand.apply(REST);
    this.loadRealHands();

    this.resize();
    this.loop();
  }

  setEvents(e: AvatarEvents) { this.events = e; }

  /** Swap procedural hands for the real-anatomy GLB hands when they load. */
  private loadRealHands() {
    const base = import.meta.env.BASE_URL;
    const w = window as unknown as Record<string, string | undefined>;
    loadGlbHand(w.__HAND_L__ ?? `${base}models/hand-L.glb`, -1).then((hand) => {
      if (this.disposed) return;
      hand.group.scale.setScalar(1.08);
      this.dominantAnchor.remove(this.rightHand.group);
      this.rightHand = hand;
      this.dominantAnchor.add(hand.group);
    }).catch(() => { /* procedural fallback stays */ });
    loadGlbHand(w.__HAND_R__ ?? `${base}models/hand-R.glb`, 1).then((hand) => {
      if (this.disposed) return;
      hand.group.scale.setScalar(1.05);
      this.supportAnchor.remove(this.leftHand.group);
      this.leftHand = hand;
      this.supportAnchor.add(hand.group);
    }).catch(() => { /* procedural fallback stays */ });
  }

  resize() {
    const w = this.canvas.clientWidth || 300;
    const h = this.canvas.clientHeight || 300;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Narrow stages: pull back so both hands stay in frame.
    this.camera.position.z = w / h < 1.15 ? 4.5 : 3.45;
    this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------- queueing

  private letterSteps(l: string, prevLetter: string): Step[] {
    const pose = ALPHABET[l];
    if (!pose) return [];
    const steps: Step[] = [];
    // Double letters re-articulate: a small dip toward rest so LL/EE read
    // as two letters, not one long hold.
    if (l === prevLetter && l !== 'J' && l !== 'Z') {
      steps.push({ pose: blendPose(pose, REST, 0.38), pos: [0, -0.045, 0], hold: 70, kind: 'letter' });
    }
    if (l === 'J') {
      steps.push({
        pose, pos: [-0.22, -0.1, 0.05], hold: 220, kind: 'path', letter: l, travel: 680,
        path: [[0, 0.12, 0], [0.01, -0.1, 0.04], [-0.04, -0.26, 0.05], [-0.16, -0.3, 0.05], [-0.23, -0.18, 0.05], [-0.22, -0.1, 0.05]],
        pathMode: 'smooth',
      });
    } else if (l === 'Z') {
      steps.push({
        pose, pos: [0.18, -0.2, 0.05], hold: 220, kind: 'path', letter: l, travel: 700,
        path: [[-0.18, 0.12, 0.05], [0.18, 0.12, 0.05], [-0.18, -0.2, 0.05], [0.18, -0.2, 0.05]],
        pathMode: 'sharp',
      });
    } else {
      steps.push({ pose, pos: [0, 0, 0], hold: holdMs('letter'), kind: 'letter', letter: l });
    }
    return steps;
  }

  /** Queue a letter sequence (fingerspelling). */
  signLetters(letters: string[], onLetter?: (l: string) => void) {
    if (onLetter) this.events = { ...this.events, onLetter };
    let prev = '';
    for (const raw of letters) {
      const l = raw.toUpperCase();
      this.queue.push(...this.letterSteps(l, prev));
      if (ALPHABET[l]) prev = l;
    }
    this.queue.push({ pose: REST, pos: [0, 0, 0], hold: holdMs('pause'), kind: 'pause' });
  }

  private wordSteps(word: string): Step[] {
    const track = WORD_SIGNS[word];
    if (!track) return [];
    return track.map((kf, i) => ({
      pose: kf.pose, pos: kf.pos, hold: kf.hold,
      kind: kf.path ? 'path' as const : 'word' as const,
      word: i === 0 ? word : undefined,
      path: kf.path, pathMode: kf.pathMode, travel: kf.travel,
    }));
  }

  /** Play a whole-word sign if known; returns false if not in dictionary. */
  playWord(word: string): boolean {
    const steps = this.wordSteps(word.toUpperCase());
    if (!steps.length) return false;
    this.queue.push(...steps, { pose: REST, pos: [0, 0, 0], hold: holdMs('pause'), kind: 'pause' });
    return true;
  }

  /** Sign any text: known words as whole signs, everything else fingerspelled. */
  signText(text: string, ev: AvatarEvents = {}) {
    this.events = ev;
    this.queue = [];
    this.current = null;
    const words = text.toUpperCase().replace(/[^A-Z \-]/g, '').split(/\s+/).filter(Boolean);
    words.forEach((w, wi) => {
      if (WORD_SIGNS[w]) {
        this.queue.push(...this.wordSteps(w));
      } else {
        let prev = '';
        const steps: Step[] = [];
        for (const l of w.split('')) { steps.push(...this.letterSteps(l, prev)); if (ALPHABET[l]) prev = l; }
        if (steps.length) steps[0] = { ...steps[0], word: w };
        this.queue.push(...steps);
      }
      // Brief pause between words only — letters flow, words breathe.
      if (wi < words.length - 1) {
        this.queue.push({ pose: blendPose(REST, this.prevTargetPose, 0.15), pos: [0, -0.06, 0], hold: holdMs('pause'), kind: 'pause' });
      }
    });
    this.queue.push({ pose: REST, pos: [0, 0, 0], hold: holdMs('pause'), kind: 'pause' });
  }

  get busy() { return this.current !== null || this.queue.length > 0; }

  stop() {
    this.queue = [];
    this.current = null;
    this.poseSpring.setTarget(REST);
    this.posSpring.setTarget([0, 0, 0]);
    this.faceLetter = '';
  }

  // ---------------------------------------------------------- playback

  private startStep(step: Step) {
    this.current = step;
    this.stepTimer = 0;
    this.holdStart = -1;
    const d = poseDistance(this.prevTargetPose, step.pose)
      + Math.hypot(step.pos[0] - this.prevTargetPos[0], step.pos[1] - this.prevTargetPos[1], step.pos[2] - this.prevTargetPos[2]) * 1.4;
    this.transitionBudget = transitionMs(d);
    this.poseSpring.setTarget(step.pose);
    this.posSpring.setTarget(step.path ? step.path[0] : step.pos);
    this.prevTargetPose = step.pose;
    this.prevTargetPos = step.pos;
    if (step.word) { this.faceLetter = ''; this.events.onWord?.(step.word); }
  }

  private finishStep() {
    this.current = null;
    if (this.queue.length) {
      this.startStep(this.queue.shift()!);
    } else {
      this.faceLetter = '';
      this.poseSpring.setTarget(REST);
      this.posSpring.setTarget([0, 0, 0]);
      this.prevTargetPose = REST;
      this.prevTargetPos = [0, 0, 0];
      this.events.onDone?.();
    }
  }

  private tick(dt: number) {
    const t = this.clock.elapsedTime;
    if (!this.current && this.queue.length) this.startStep(this.queue.shift()!);

    if (this.current) {
      const step = this.current;
      this.stepTimer += dt * 1000;
      if (step.path && step.travel) {
        const u = clamp(this.stepTimer / step.travel, 0, 1);
        this.posSpring.setTarget(sampleTrajectory(step.path, u, step.pathMode ?? 'smooth'));
        if (this.holdStart < 0 && u >= 0.55 && step.letter) {
          // Path letters announce mid-stroke, when the shape is readable.
          this.faceLetter = step.letter;
          this.events.onLetter?.(step.letter);
          this.holdStart = -2; // announced; hold clock starts at travel end
        }
        if (u >= 1 && this.holdStart < 0) this.holdStart = this.stepTimer;
        if (this.holdStart >= 0 && this.stepTimer - this.holdStart >= step.hold) this.finishStep();
      } else {
        const arrived = this.poseSpring.arrived && this.posSpring.maxError() < 0.035;
        if (this.holdStart < 0 && (arrived || this.stepTimer >= this.transitionBudget)) {
          // Readable hold starts on arrival — face letter syncs to it.
          this.holdStart = this.stepTimer;
          if (step.letter) { this.faceLetter = step.letter; this.events.onLetter?.(step.letter); }
        }
        const hardCap = this.transitionBudget + step.hold + 650;
        if ((this.holdStart >= 0 && this.stepTimer - this.holdStart >= step.hold)
          || this.stepTimer >= hardCap) this.finishStep();
      }
    }

    // Idle life blends out while signing, back in at rest.
    const idleTarget = this.busy ? 0 : 1;
    this.idleAmount += clamp(idleTarget - this.idleAmount, -dt * 3.2, dt * 3.2);
    if (!this.busy) this.poseSpring.setTarget(idlePose(REST, t, this.idleAmount));

    this.curPose = this.poseSpring.step(dt);
    const pos = this.posSpring.step(dt);
    this.rightHand.apply(this.curPose);
    // Dominant hand travels in signing space from its anchor; a whisper of
    // anchor rotation follows travel so movement feels bodily, not sliding.
    this.dominantAnchor.position.set(
      Avatar.DOMINANT_BASE.x + pos[0] * 0.70,
      Avatar.DOMINANT_BASE.y + pos[1] * 0.55,
      Avatar.DOMINANT_BASE.z + pos[2] * 0.6,
    );
    this.dominantAnchor.rotation.z = -pos[0] * 0.06;
    this.dominantAnchor.rotation.x = pos[1] * 0.04;

    // Support hand: living rest, faint sympathetic motion while signing.
    const leftAmount = 0.55 + this.idleAmount * 0.45;
    this.leftHand.apply(idlePose(REST, t + 2.1, leftAmount));
    this.supportAnchor.position.y = Avatar.SUPPORT_BASE.y
      + Math.sin(t * 0.9) * 0.012 + (this.busy ? Math.abs(pos[1]) * 0.03 : 0);
    this.supportAnchor.rotation.z = 0.05 + Math.sin(t * 0.6) * 0.012;
  }

  private loop = () => {
    if (this.disposed) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.tick(dt);
    this.renderer.render(this.scene, this.camera);
    this.raf = requestAnimationFrame(this.loop);
  };

  dispose() { this.disposed = true; cancelAnimationFrame(this.raf); this.renderer.dispose(); }
}

export { ILY };
