import * as THREE from './vendor/three/three.module.js';
import { build, camera, dispose, newLook, pose, stage, validate } from './buddy-build.mjs';

const { core, event } = window.__TAURI__;
const canvas = document.querySelector('#buddy-scene');
const picture = document.querySelector('#buddy-picture');
const hit = document.querySelector('#buddy-hit');
const sleepIcon = document.querySelector('#buddy-sleep');
const heart = document.querySelector('#buddy-heart');
const error = document.querySelector('#buddy-error');
const look = newLook();
const recipeCache = new Map();
let preferences = null;
let frame = {visible:false, x:0, y:0, sleeping:false, music:false};
let renderer, scene, projection, model;
let pictureUrls;
let request = 0;
let appearance = '';
let pendingAppearance = '';
let animation = 0;
let nextWake = 0;
let lastDraw = 0;
let nextBlink = 0;
let nextTwitch = 0;
let lastSize = '';
let lastPose = null;
let stableFrames = 0;
let dozedAt = 0;
let pointer = null;
let suppressClick = false;
let dragQueue = Promise.resolve();

function showError(message) {
  error.textContent = message;
  error.hidden = false;
}

function resize() {
  if (!renderer) return;
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const key = `${width}:${height}:${ratio}`;
  if (lastSize === key) return;
  lastSize = key;
  lastPose = null;
  renderer.setPixelRatio(ratio);
  renderer.setSize(width, height, false);
  projection.aspect = width / height;
  projection.updateProjectionMatrix();
}

function draw(now) {
  animation = 0;
  if (!frame.visible || !preferences?.enabled || !model || pictureUrls) return;
  if (now - lastDraw >= 30) {
    lastDraw = now;
    resize();
    if (!nextBlink || now > nextBlink + 170) nextBlink = now + 2200 + Math.random() * 3300;
    if (!nextTwitch || now > nextTwitch + 350) nextTwitch = now + 3800 + Math.random() * 4100;
    const nearby = Math.hypot(frame.x, frame.y) < 38;
    const idle = frame.sleeping && !nearby && !frame.thinking;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    dozedAt = idle ? dozedAt || now : 0;
    const sway = !reduced && idle && now - dozedAt < 12_000;
    const thinking = !reduced && frame.thinking;
    const music = !reduced && !idle && frame.music;
    const blink = !reduced && !idle && now >= nextBlink;
    const twitch = !reduced && !idle && now >= nextTwitch;
    sleepIcon.hidden = !idle;
    heart.hidden = idle || !nearby || reduced;
    const motion = pose(model, look, {t:now, at:{x:frame.x,y:frame.y}, idle, sway, near:nearby, music,
      thinking, blink, twitch:twitch ? 0 : -1, hop:-1});
    const changed = !lastPose || motion.some((value, index) => Math.abs(value - lastPose[index]) >= 0.0005);
    if (changed || thinking || music || sway) {
      renderer.render(scene, projection);
      lastPose = motion;
    }
    stableFrames = changed || thinking || music || sway || blink || twitch ? 0 : stableFrames + 1;
    if (stableFrames >= 3) {
      if (!idle && !reduced) nextWake = setTimeout(wake, Math.max(0, Math.min(nextBlink, nextTwitch) - now));
      return;
    }
  }
  animation = requestAnimationFrame(draw);
}

function wake() {
  clearTimeout(nextWake);
  stableFrames = 0;
  if (!animation && frame.visible && preferences?.enabled && model && !pictureUrls) animation = requestAnimationFrame(draw);
}

function releasePictures(urls) {
  for (const url of Object.values(urls || {})) if (url) URL.revokeObjectURL(url);
}

function clearPictures() {
  releasePictures(pictureUrls);
  pictureUrls = null;
  picture.removeAttribute('src');
  picture.hidden = true;
  canvas.hidden = false;
}

function paintPicture() {
  const nearby = Math.hypot(frame.x, frame.y) < 38;
  const idle = frame.sleeping && !nearby && !frame.thinking;
  const url = (idle && pictureUrls.sleep) || (frame.talking && pictureUrls.talk) || pictureUrls.idle;
  if (picture.src !== url) picture.src = url;
  picture.classList.toggle('drowsy', idle && !pictureUrls.sleep);
  picture.classList.toggle('thinking', Boolean(frame.thinking));
  picture.hidden = !frame.visible || !preferences.enabled;
  sleepIcon.hidden = picture.hidden || !idle;
  heart.hidden = picture.hidden || idle || !nearby || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

async function loadPicture(kind, asset) {
  if (!asset) return null;
  const bytes = await core.invoke('buddy_picture', {kind, id:asset.id});
  const data = Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes;
  return URL.createObjectURL(new Blob([data], {type:asset.mime}));
}

function applyFrame(value) {
  if (!value) return;
  frame = value;
  if (!frame.visible) {
    sleepIcon.hidden = true;
    heart.hidden = true;
    if (animation) cancelAnimationFrame(animation);
    animation = 0;
  }
  if (pictureUrls) paintPicture();
  else wake();
}

async function recipe(character) {
  if (!recipeCache.has(character)) {
    const response = await fetch(`buddies/${character}.json`);
    if (!response.ok) throw new Error('Buddy recipe unavailable');
    const result = validate(await response.json());
    if (!result.ok) throw new Error('Unusable Buddy recipe');
    recipeCache.set(character, result.recipe);
  }
  return recipeCache.get(character);
}

async function applyPreferences(value) {
  if (!value?.buddy) return;
  preferences = value.buddy;
  document.body.style.setProperty('--buddy-size', `${preferences.size}px`);
  const free = preferences.side === 'free';
  hit.dataset.free = String(free);
  hit.hidden = !preferences.enabled || !(free || preferences.chat);
  hit.setAttribute('aria-label', free ? 'Move Buddy' : 'Chat with Buddy');
  canvas.style.opacity = String(preferences.opacity / 100);
  picture.style.opacity = canvas.style.opacity;
  if (!preferences.enabled) {
    request++;
    pendingAppearance = '';
    if (pictureUrls) paintPicture();
    return;
  }
  if (preferences.character === 'image' && preferences.pictures?.idle) {
    const {idle, sleep, talk} = preferences.pictures;
    const key = `image/${idle.id}/${sleep?.id || ''}/${talk?.id || ''}`;
    if (appearance === key) {
      if (pendingAppearance) { request++; pendingAppearance = ''; }
      paintPicture();
      return;
    }
    if (pendingAppearance === key) return;
    pendingAppearance = key;
    const id = ++request;
    const urls = {};
    try {
      urls.idle = await loadPicture('idle', idle);
      if (id !== request) { releasePictures(urls); return; }
      urls.sleep = await loadPicture('sleep', sleep).catch(() => null);
      if (id !== request) { releasePictures(urls); return; }
      urls.talk = await loadPicture('talk', talk).catch(() => null);
      if (id !== request) { releasePictures(urls); return; }
      clearPictures();
      pictureUrls = urls;
      canvas.hidden = true;
      appearance = key;
      pendingAppearance = '';
      document.body.dataset.character = 'image';
      delete document.body.dataset.palette;
      error.hidden = true;
      paintPicture();
      return;
    } catch (_) {
      releasePictures(urls);
      if (id !== request) return;
      pendingAppearance = '';
    }
  }
  if (pictureUrls) clearPictures();
  const character = ['cat', 'dog', 'owl'].includes(preferences.character) ? preferences.character : 'cat';
  const palette = preferences.palette;
  const key = character + '/' + palette;
  if (key === appearance) {
    if (pendingAppearance) { request++; pendingAppearance = ''; }
    wake();
    return;
  }
  if (pendingAppearance === key) return;
  pendingAppearance = key;
  const id = ++request;
  try {
    const selected = await recipe(character);
    if (id !== request) return;
    if (!renderer) {
      renderer = new THREE.WebGLRenderer({canvas, alpha:true, antialias:true, powerPreference:'low-power'});
      projection = camera(THREE);
    }
    const next = build(THREE, selected, palette);
    if (scene) dispose(scene);
    model = next;
    scene = stage(THREE, model);
    lastPose = null;
    appearance = key;
    pendingAppearance = '';
    document.body.dataset.character = character;
    document.body.dataset.palette = palette;
    error.hidden = true;
    wake();
  } catch (_) {
    if (id === request) { pendingAppearance = ''; showError('3D Buddy is unavailable'); }
  }
}

function move(phase) {
  dragQueue = dragQueue.then(() => core.invoke('drag_buddy', {phase})).catch(error => showError(String(error)));
}

hit.addEventListener('pointerdown', event => {
  if (preferences?.side !== 'free' || event.button !== 0) return;
  hit.setPointerCapture(event.pointerId);
  pointer = {id:event.pointerId, x:event.screenX, y:event.screenY, dragging:false};
});
hit.addEventListener('pointermove', event => {
  if (pointer?.id !== event.pointerId || pointer.dragging) return;
  if (Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) < 4) return;
  pointer.dragging = true;
  move('start');
});
function endDrag(event, phase) {
  if (pointer?.id !== event.pointerId) return;
  if (pointer.dragging) {
    suppressClick = true;
    move(phase);
    setTimeout(() => { suppressClick = false; }, 0);
  }
  pointer = null;
}
hit.addEventListener('pointerup', event => endDrag(event, 'finish'));
hit.addEventListener('pointercancel', event => endDrag(event, 'cancel'));
hit.addEventListener('lostpointercapture', event => endDrag(event, 'cancel'));
hit.addEventListener('click', () => {
  if (!suppressClick && preferences?.chat) core.invoke('buddy_open_chat').catch(error => showError(String(error)));
});

let hasFrame = false;
let hasSettings = false;
await event.listen('poni-buddy-frame', ({payload}) => { hasFrame = true; applyFrame(payload); });
await event.listen('poni-settings-changed', ({payload}) => { hasSettings = true; void applyPreferences(payload); });
try {
  const [initial, pose] = await Promise.all([core.invoke('get_poni_settings'), core.invoke('buddy_frame')]);
  if (!hasFrame) applyFrame(pose);
  if (!hasSettings) await applyPreferences(initial);
} catch (_) { showError('Could not load Buddy'); }
