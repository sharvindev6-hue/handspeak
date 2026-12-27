/**
 * HANDSPEAK — app shell.
 * Conversation view: sign → letters → words → speech (left), and
 * text/voice → signing robot (right), with a shared transcript.
 * Studio view: dataset recorder + model info (the training tools).
 */
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/jetbrains-mono';
import { initHands, detectImage, detectVideo, drawResult } from './hands';
import { normalizeHand, VECTOR_LEN } from './normalize';
import { loadClassifier, predict, classifierReady, type Prediction } from './classifier';
import { Speller } from './spell';
import { Avatar } from './avatar';
import { SigningQueue, signWords } from './signing';
import { KNOWN_WORDS } from './signs';
import { speak, setVoiceEnabled, isVoiceEnabled, startListening, type ListenHandle } from './speech';

const BASE = import.meta.env.BASE_URL;
const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

// ---------- DOM ----------
const statusEl = $('status');
const stage = $('stage');
const video = $<HTMLVideoElement>('video');
const image = $<HTMLImageElement>('image');
const overlay = $<HTMLCanvasElement>('overlay');
const hint = $('stage-hint');
const ctx = overlay.getContext('2d')!;
const bigLetter = $('big-letter');
const lockRing = $('lock-ring') as unknown as SVGCircleElement;
const candidatesEl = $('candidates');
const wordBuilt = $('word-built');
const confBar = $('conf-bar');
const gapBar = $('gap-bar');
const caption = $('avatar-caption');
const transcript = $('transcript');
const textInput = $<HTMLInputElement>('text-input');

// ---------- state ----------
type Mode = 'camera' | 'image';
let mode: Mode = 'image';
let stream: MediaStream | null = null;
let raf = 0;
let lastLandmarks: { x: number; y: number; z: number }[][] = [];
let lastPred: Prediction | null = null;
let lastFrame = performance.now();
let avatar: Avatar | undefined;
let signing: SigningQueue | undefined;
let listenHandle: ListenHandle | null = null;

let letterCount = 0, wordCount = 0;
function sendReply(text: string) {
  addBubble('sign', text);
  wordCount += text.split(/\s+/).length;
  $('tele-words').textContent = String(wordCount);
  speak(text);
}
for (const button of $('replies').querySelectorAll('button')) {
  button.addEventListener('click', () => sendReply(button.textContent!.trim()));
}
const speller = new Speller({
  onLetter: () => {
    renderTiles(speller.state.word);
    letterCount++;
    $('tele-letters').textContent = String(letterCount);
  },
  onWord: (w) => {
    renderTiles('');
    sendReply(w);
  },
});

const sessionStart = Date.now();
setInterval(() => {
  const s = Math.floor((Date.now() - sessionStart) / 1000);
  $('tele-time').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}, 1000);

function setStatus(text: string, cls: 'loading' | 'ready' | 'error') {
  const t = statusEl.querySelector('.status-text');
  if (t) t.textContent = text;
  statusEl.className = `status ${cls}`;
}

const emptyChat = $('empty-chat');
function addBubble(kind: 'sign' | 'voice', text: string) {
  emptyChat.remove();
  const div = document.createElement('div');
  div.className = `bubble ${kind}`;
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('class', 'ic');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', kind === 'sign' ? '#i-hand' : '#i-sound');
  icon.appendChild(use);
  div.appendChild(icon);
  const body = document.createElement('span');
  body.className = 'b-text';
  body.textContent = text;
  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = (kind === 'sign' ? 'Signer' : 'Speaker') + ' · ' +
    new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  body.appendChild(meta);
  div.appendChild(body);
  transcript.appendChild(div);
  transcript.scrollTop = transcript.scrollHeight;
}

/** Word tiles — the committed letters, popping in as they lock. */
function renderTiles(word: string) {
  if (wordBuilt.dataset.w === word) return;
  const prev = Number(wordBuilt.dataset.n ?? 0);
  wordBuilt.dataset.w = word;
  wordBuilt.dataset.n = String(word.length);
  wordBuilt.innerHTML = '';
  for (let i = 0; i < word.length; i++) {
    const t = document.createElement('span');
    t.className = 'tile' + (i >= prev ? ' pop' : '');
    t.textContent = word[i];
    wordBuilt.appendChild(t);
  }
}

// ---------- HUD ----------
const RING_C = 175.9;
function updateHUD() {
  const s = speller.state;
  const shown = mode === 'camera' ? s.candidate : lastPred?.letter ?? null;
  bigLetter.textContent = shown ?? '–';
  const top2 = mode === 'camera' ? s.top2 : lastPred?.top2 ?? [];
  candidatesEl.textContent = top2.length
    ? top2.map(t => `${t.letter} ${(t.conf * 100).toFixed(0)}%`).join('   ·   ')
    : 'waiting for a hand…';
  renderTiles(s.word);
  const conf = mode === 'camera' ? s.conf : lastPred?.conf ?? 0;
  confBar.style.width = `${(conf * 100).toFixed(1)}%`;
  gapBar.style.width = `${(s.gapProgress * 100).toFixed(1)}%`;
  lockRing.style.strokeDashoffset = String(RING_C * (1 - (mode === 'camera' ? s.lockProgress : 0)));
}

// ---------- prediction ----------
function predictFromLandmarks(): Prediction | null {
  if (!lastLandmarks.length || !classifierReady()) return null;
  return predict(normalizeHand(lastLandmarks[0]));
}

// ---------- image mode ----------
function sizeOverlay(w: number, h: number) { overlay.width = w; overlay.height = h; }

const guide = $('input-guide');
const cameraButton = $<HTMLButtonElement>('btn-camera');
const imageButton = $<HTMLButtonElement>('btn-image');
const sample = `${BASE}test/hand-sample.jpg`;
let requestId = 0;
function setLoading(loading: boolean) {
  cameraButton.disabled = loading || mode === 'camera';
  imageButton.disabled = loading;
  $<HTMLButtonElement>('btn-upload').disabled = loading || mode === 'camera';
  $<HTMLButtonElement>('btn-test').disabled = loading || mode === 'camera';
}
function clearDetection() {
  lastPred = null;
  lastLandmarks = [];
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  speller.resetTracking();
  updateHUD();
}
async function enterImageMode(message?: string) {
  requestId++;
  mode = 'image';
  stopCamera();
  clearDetection();
  setLoading(true);
  guide.textContent = message ?? 'Image · add a letter, then send';
  $('btn-image').classList.add('active');
  $('btn-camera').classList.remove('active');
  stage.classList.remove('mirrored');
  video.hidden = true;
  setStatus('Loading vision model', 'loading');
  try {
    await initHands('IMAGE');
    setStatus('Image mode', 'ready');
    if (image.complete && image.naturalWidth) runImage();
    else loadImageSrc(sample);
  } catch {
    setStatus('Tracking unavailable', 'error');
    hint.hidden = false;
    hint.textContent = 'Try Image again or use Quick replies below.';
  } finally {
    setLoading(false);
  }
}
function runImage() {
  image.hidden = false;
  sizeOverlay(image.naturalWidth, image.naturalHeight);
  const result = detectImage(image);
  lastLandmarks = result.landmarks;
  drawResult(ctx, result, overlay.width, overlay.height);
  lastPred = predictFromLandmarks();
  hint.hidden = true;
  updateHUD();
}
function loadImageSrc(src: string) {
  clearDetection();
  if (image.src.startsWith('blob:')) URL.revokeObjectURL(image.src);
  image.onload = () => { if (mode === 'image') runImage(); };
  image.onerror = () => {
    if (mode !== 'image') return;
    image.hidden = true;
    hint.hidden = false;
    hint.textContent = 'Could not open this image. Try another photo.';
  };
  image.src = src;
}
$('btn-upload').addEventListener('click', () => $('file-input').click());
$('file-input').addEventListener('change', (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f && mode === 'image') {
    guide.textContent = 'Photo · add a letter, then send';
    loadImageSrc(URL.createObjectURL(f));
  }
});
$('btn-test').addEventListener('click', () => {
  guide.textContent = 'Sample hand · add a letter, then send';
  loadImageSrc(sample);
});
$('btn-image').addEventListener('click', () => void enterImageMode());

// ---------- camera mode ----------
function stopCamera() {
  cancelAnimationFrame(raf);
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  video.srcObject = null;
  recording = false;
}
async function enterCameraMode() {
  const id = ++requestId;
  mode = 'camera';
  clearDetection();
  setLoading(false);
  guide.textContent = 'Allow camera access or choose Image to cancel';
  $('btn-camera').classList.add('active');
  $('btn-image').classList.remove('active');
  stage.classList.add('mirrored');
  image.hidden = true;
  hint.hidden = true;
  setStatus('Starting camera', 'loading');
  try {
    const acquired = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    if (id !== requestId) {
      acquired.getTracks().forEach(track => track.stop());
      return;
    }
    stream = acquired;
    video.srcObject = stream;
    video.hidden = false;
    await video.play();
    if (id !== requestId) return;
    setLoading(true);
    await initHands('VIDEO');
  } catch (err) {
    if (id === requestId) await enterImageMode((err as Error).name === 'NotAllowedError'
      ? 'Camera blocked. Allow access in site settings or use Quick replies.'
      : 'Camera unavailable. Try an image or Quick replies.');
    return;
  }
  setLoading(false);
  guide.textContent = 'Hold each letter steady · lower your hand to send';
  stream.getVideoTracks()[0]?.addEventListener('ended', () => {
    if (id === requestId) void enterImageMode('Camera disconnected. Try Camera again or use Quick replies.');
  });
  setStatus('Live · camera', 'ready');
  sizeOverlay(video.videoWidth, video.videoHeight);
  lastFrame = performance.now();
  const loop = () => {
    if (mode !== 'camera') return;
    const now = performance.now();
    const dt = Math.min(now - lastFrame, 100);
    lastFrame = now;
    if (video.readyState >= 2) {
      const result = detectVideo(video, now);
      lastLandmarks = result.landmarks;
      drawResult(ctx, result, overlay.width, overlay.height);
      lastPred = predictFromLandmarks();
      speller.feed(lastPred, dt);
      if (recording && lastLandmarks.length) {
        samples.push({ label: letterSel.value, v: Array.from(normalizeHand(lastLandmarks[0])) });
        persist();
        $('rec-progress').textContent = `recording… ${samples.length}/${recordTarget}`;
        if (samples.length >= recordTarget) { recording = false; flash(`Done — 30 frames of ${letterSel.value}.`); }
      }
      updateHUD();
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
}
$('btn-camera').addEventListener('click', () => void enterCameraMode());

// ---------- manual commits (image mode / accessibility) ----------
$('btn-commit-letter').addEventListener('click', () => {
  const l = mode === 'camera' ? speller.state.candidate : lastPred?.letter;
  if (l) speller.commitLetter(l);
  updateHUD();
});
$('btn-commit-word').addEventListener('click', () => { speller.commitWord(); updateHUD(); });
$('btn-backspace').addEventListener('click', () => { speller.backspace(); updateHUD(); });

// ---------- avatar / output side ----------
const feedback = $('composer-feedback');
const stopButton = $('btn-stop');
stopButton.addEventListener('click', () => signing?.stop());
function signIt(text: string) {
  const clean = text.trim();
  if (!clean) return;
  addBubble('voice', clean);
  feedback.textContent = !signing ? 'Interpreter unavailable. Message sent as text.'
    : !signWords(clean).length ? 'Sent as text. The interpreter signs A–Z only.'
    : /[0-9]/.test(clean) ? 'Numbers appear in the conversation but aren’t signed.' : '';
  signing?.enqueue(clean);
}
$('btn-sign-it').addEventListener('click', () => { signIt(textInput.value); textInput.value = ''; });
textInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) { signIt(textInput.value); textInput.value = ''; }
});
const voiceButton = $<HTMLButtonElement>('btn-voice');
if (!window.speechSynthesis) {
  setVoiceEnabled(false);
  voiceButton.disabled = true;
  voiceButton.classList.remove('active');
  voiceButton.setAttribute('aria-pressed', 'false');
  $('voice-state').textContent = 'Text only';
}
voiceButton.addEventListener('click', () => {
  setVoiceEnabled(!isVoiceEnabled());
  voiceButton.classList.toggle('active', isVoiceEnabled());
  voiceButton.setAttribute('aria-pressed', String(isVoiceEnabled()));
  $('voice-state').textContent = isVoiceEnabled() ? 'Speech on' : 'Speech off';
});
$('btn-mic').addEventListener('click', () => {
  const btn = $('btn-mic');
  if (listenHandle) { listenHandle.stop(); return; }
  let received = false;
  listenHandle = startListening(
    (text, final) => {
      if (final) { received = true; signIt(text); }
      else feedback.textContent = 'Listening: ' + text;
    },
    error => {
      btn.classList.remove('listening');
      btn.setAttribute('aria-pressed', 'false');
      listenHandle = null;
      if (!received) feedback.textContent = error === 'not-allowed'
        ? 'Microphone blocked. Allow access in site settings or type instead.'
        : 'No speech received. Try again or type a message.';
    },
  );
  if (listenHandle) {
    btn.classList.add('listening');
    btn.setAttribute('aria-pressed', 'true');
    feedback.textContent = 'Listening… Tap the microphone to stop.';
  } else feedback.textContent = 'Speech recognition unavailable. Type a message instead.';
});
const quick = $('quick-words');
for (const w of KNOWN_WORDS) {
  const b = document.createElement('button');
  b.textContent = w;
  b.addEventListener('click', () => signIt(w));
  quick.appendChild(b);
}
$('btn-clear-transcript').addEventListener('click', () => {
  signing?.stop();
  window.speechSynthesis?.cancel();
  transcript.replaceChildren(emptyChat);
  feedback.textContent = '';
});

// ---------- tabs ----------
function showTab(which: 'conversation' | 'studio') {
  $('view-conversation').hidden = which !== 'conversation';
  $('view-studio').hidden = which !== 'studio';
  $('tab-conversation').classList.toggle('active', which === 'conversation');
  $('tab-studio').classList.toggle('active', which === 'studio');
  if (which === 'conversation') avatar?.resize();
}
$('tab-conversation').addEventListener('click', () => showTab('conversation'));
$('tab-studio').addEventListener('click', () => showTab('studio'));

// ---------- studio: dataset recorder ----------
interface Sample { label: string; v: number[] }
const STORE_KEY = 'handspeak-dataset-v1';
let samples: Sample[] = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]');
let recording = false;
let recordTarget = 0;

const letterSel = $<HTMLSelectElement>('letter');
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  const opt = document.createElement('option');
  opt.value = c; opt.textContent = c;
  letterSel.appendChild(opt);
}
function persist() { localStorage.setItem(STORE_KEY, JSON.stringify(samples)); renderCounts(); }
function renderCounts() {
  const counts = new Map<string, number>();
  for (const s of samples) counts.set(s.label, (counts.get(s.label) ?? 0) + 1);
  $('counts').textContent = counts.size
    ? [...counts.entries()].map(([k, n]) => `${k}:${n}`).join('  ') + `  (total ${samples.length})`
    : 'none yet';
}
function flash(msg: string) {
  const el = $('rec-progress');
  el.textContent = msg;
  setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, 2500);
}
$('btn-add-sample').addEventListener('click', () => {
  if (!lastLandmarks.length) { flash('No hand detected — nothing to sample.'); return; }
  samples.push({ label: letterSel.value, v: Array.from(normalizeHand(lastLandmarks[0])) });
  persist();
  flash(`Sample added: ${letterSel.value} (${samples.length} total)`);
});
$('btn-record').addEventListener('click', () => {
  if (mode !== 'camera') { flash('Recording needs camera mode (Conversation tab).'); return; }
  recording = true; recordTarget = samples.length + 30;
  flash('Recording 30 frames — hold the letter steady…');
});
$('btn-download').addEventListener('click', () => {
  const payload = {
    meta: {
      app: 'handspeak', created: new Date().toISOString(),
      features: VECTOR_LEN,
      layout: '21 landmarks × xyz; wrist-centered, palm-scaled, rotation-canonical (see normalize.ts)',
    },
    samples,
  };
  const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'handspeak-dataset.json';
  a.click();
  URL.revokeObjectURL(a.href);
});
$('btn-clear').addEventListener('click', () => { samples = []; persist(); flash('Dataset cleared.'); });
renderCounts();

// ---------- boot ----------
try {
  avatar = new Avatar($('avatar') as HTMLCanvasElement);
  signing = new SigningQueue(avatar, {
    onLetter: l => { caption.textContent = 'Fingerspelling: ' + l; },
    onWord: w => { caption.textContent = 'Signing: ' + w; },
  }, count => {
    stopButton.hidden = count === 0;
    stopButton.textContent = count > 1 ? `Stop signing · ${count - 1} queued` : 'Stop signing';
    if (!count) caption.textContent = 'Ready. Type or speak to sign again.';
  });
  window.addEventListener('resize', () => avatar?.resize());
  new ResizeObserver(() => avatar?.resize()).observe(document.querySelector('.robot-stage')!);
} catch {
  caption.textContent = '3D unavailable. Use text chat below.';
}

(async () => {
  setLoading(true);
  try {
    const m = await loadClassifier();
    $('model-info').innerHTML =
      `letters.json · val acc <b style="color:var(--accent2)">${((m.valAcc ?? 0) * 100).toFixed(1)}%</b>` +
      ` · top-2 ${((m.valTop2 ?? 0) * 100).toFixed(1)}%<br>MLP 63→128→64→26, trained from scratch (training/train.mjs)`;
  } catch {
    $('model-info').textContent = 'classifier not trained yet — run training pipeline (see training/README.md)';
  }
  await enterImageMode(classifierReady() ? 'Sample hand · add a letter, then send' : 'Letter recognition unavailable. Use Quick replies.');
})();
