// A Buddy made from a recipe: plain data (JSON) that says which shapes it's built of and in which colours, where its
// eyes and ears sit and how it moves (docs/buddy-format.md). Poni's cat, dog and owl are recipes (ui/buddies/*.json);
// so are the Buddies made in Buddy Studio (poni.web.id), which Poni installs only when they're signed (buddy.rs).
// The Studio uses this same file, so it has no Poni globals: three.js is passed in. cat.js keeps its own timing
// (when to blink, when it dozes off…); what a frame looks like is pose() here, for both.

export const FORMAT = 1;
// what a recipe may ask for: more parts, finer shapes or more colours than this are turned down
export const LIMITS = { parts: 400, depth: 4, segments: 64, vertices: 250000, palettes: 12, colors: 32, flags: 8, ears: 4, eyes: 8 };
// How the cat hangs and moves; a recipe's rig starts from it. `y`: how high it sits in its square; `turn`, `gain`: how
// far it turns its head after the mouse; `ears`: their tilt at rest and what a twitch, a pat, an answer and a failed
// one add (`flop`: they hang and swing after the head); `hit`: the part of its square that takes clicks (left, top,
// right, bottom, as fractions); `tilt`: it tips its head at a mouse that comes close (the owl does).
export const BASE_RIG = { y: -0.22, turn: 0.7, gain: 1.1, tilt: 0, ears: { rest: -0.42, twitch: -0.35, pet: -0.15, joy: 0.18, sad: -0.45, flop: false }, hit: [0.18, 0.22, 0.82, 0.92] };
// how tall the camera's view is where the buddy hangs (2 × 7.4 × tan 15°): to turn a rig's `y` into a share of its square
export const VIEW = 2 * 7.4 * Math.tan(Math.PI / 12);
export const VOICES = ['cat', 'dog', 'owl', 'plain'];

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (cur, target, k) => cur + (target - cur) * k;
const neg = (v) => (v === 0 ? 0 : -v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ------------------------------------------------------------------ the recipe, checked
// Each shape's numbers (three.js's own, in its order) with their defaults: L a length, Z a length that may be 0,
// S/S1/S2 a number of segments (at least 3, 1, 2), A an angle, R an arc.
const ARGS = {
  sphere: [['L', 1], ['S', 48], ['S2', 32], ['A', 0], ['R', TAU], ['A', 0], ['R', Math.PI]],
  cone: [['L', 1], ['L', 1], ['S', 32], ['S1', 1]],
  capsule: [['L', 1], ['L', 1], ['S1', 4], ['S', 8], ['S1', 1]],
  cylinder: [['Z', 1], ['Z', 1], ['L', 1], ['S', 32], ['S1', 1]],
  torus: [['L', 1], ['L', 0.4], ['S', 12], ['S', 48], ['R', TAU]],
  circle: [['L', 1], ['S', 32], ['A', 0], ['R', TAU]],
  box: [['L', 1], ['L', 1], ['L', 1], ['S1', 1], ['S1', 1], ['S1', 1]],
};
const RANGE = { L: [0.001, 4], Z: [0, 4], S: [3, LIMITS.segments], S1: [1, LIMITS.segments], S2: [2, LIMITS.segments], A: [-TAU, TAU], R: [0.01, TAU] };
const COMMON = ['shape', 'name', 'pos', 'rot', 'scale', 'onHead', 'spin', 'mirror', 'if', 'unless', 'role'];
const FIELDS = {
  mesh: [...COMMON, 'args', 'color', 'mat', 'opacity', 'outline'],
  group: [...COMMON, 'parts'],
  eye: [...COMMON, 'size', 'iris', 'round', 'white', 'pupil', 'rim'],
};
const HEX = /^#[0-9a-fA-F]{6}$/;
const KEY = /^[A-Za-z][A-Za-z0-9]{0,23}$/;

class Bad extends Error {}
const fail = (path, why) => { throw new Bad(`${path}: ${why}`); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function only(o, path, allowed) {
  if (!isObj(o)) fail(path, 'should be an object');
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(path ? `${path}.${k}` : k, 'unknown field');
}
// numbers out of range are brought into it; anything else that isn't a number is turned down
function num(v, path, lo, hi, def) {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, 'should be a number');
  return clamp(v, lo, hi);
}
function vec(v, path, lo, hi, def) {
  if (v === undefined) return def.slice();
  if (!Array.isArray(v) || v.length !== def.length) fail(path, `should be ${def.length} numbers`);
  return v.map((x, i) => num(x, `${path}[${i}]`, lo, hi));
}
function text(v, path, max, def) {
  if (v === undefined && def !== undefined) return def;
  if (typeof v !== 'string' || !v.trim()) fail(path, 'should be some text');
  if (v.length > max) fail(path, `should be at most ${max} characters`);
  if (/[\u0000-\u001f\u007f]/.test(v)) fail(path, 'has a control character');
  return v.trim();
}
function bool(v, path, def) {
  if (v === undefined) return def;
  if (typeof v !== 'boolean') fail(path, 'should be true or false');
  return v;
}
// a colour: "#rrggbb", a palette colour's name, or a list of those (the first the palette has)
function color(v, path) {
  const list = Array.isArray(v) ? v : [v];
  if (!list.length || list.length > 4) fail(path, 'should be a colour or a list of up to 4');
  for (const c of list) if (typeof c !== 'string' || !(HEX.test(c) || KEY.test(c))) fail(path, 'should be "#rrggbb" or the name of a palette colour');
  return Array.isArray(v) ? list.slice() : v;
}
function names(v, path) {
  const list = Array.isArray(v) ? v : [v];
  if (!list.length || list.length > 4) fail(path, 'should be a name or a list of up to 4');
  for (const c of list) if (typeof c !== 'string' || !KEY.test(c)) fail(path, 'should be the name of a palette colour or flag');
  return list.slice();
}

function geometryArgs(shape, v, path) {
  const spec = ARGS[shape];
  if (v === undefined) v = [];
  if (!Array.isArray(v) || v.length > spec.length) fail(path, `should be up to ${spec.length} numbers`);
  return spec.map(([kind, def], i) => {
    const [lo, hi] = RANGE[kind];
    const n = num(v[i], `${path}[${i}]`, lo, hi, def);
    return kind[0] === 'S' ? Math.round(n) : n;
  });
}

// One part, its fields checked and filled in.
function part(raw, path, depth) {
  if (!isObj(raw)) fail(path, 'should be an object');
  const shape = raw.shape;
  const kind = shape === 'group' ? 'group' : shape === 'eye' ? 'eye' : has(ARGS, shape) ? 'mesh' : null;
  if (!kind) fail(`${path}.shape`, `should be one of ${[...Object.keys(ARGS), 'group', 'eye'].join(', ')}`);
  only(raw, path, FIELDS[kind]);
  const p = { shape };
  if (raw.name !== undefined) p.name = text(raw.name, `${path}.name`, 40);
  if (raw.onHead !== undefined) {
    if (raw.pos !== undefined || raw.rot !== undefined) fail(`${path}.onHead`, 'replaces pos and rot; leave those out');
    p.onHead = vec(raw.onHead, `${path}.onHead`, -4, 4, [0, 0, 0]);
    p.onHead[2] = clamp(p.onHead[2], -0.5, 0.5);
  }
  p.pos = vec(raw.pos, `${path}.pos`, -4, 4, [0, 0, 0]);
  p.rot = vec(raw.rot, `${path}.rot`, -7, 7, [0, 0, 0]);
  p.scale = typeof raw.scale === 'number' ? Array(3).fill(num(raw.scale, `${path}.scale`, 0.001, 4)) : vec(raw.scale, `${path}.scale`, 0.001, 4, [1, 1, 1]);
  p.spin = num(raw.spin, `${path}.spin`, -7, 7, 0);
  if (raw.if !== undefined) p.if = names(raw.if, `${path}.if`);
  if (raw.unless !== undefined) p.unless = names(raw.unless, `${path}.unless`);
  if (raw.role !== undefined) {
    const roles = kind === 'eye' ? [] : kind === 'group' ? ['ear'] : ['ear', 'tongue'];
    if (!roles.includes(raw.role)) fail(`${path}.role`, roles.length ? `should be ${roles.join(' or ')}` : 'an eye has no role');
    p.role = raw.role;
  }
  if (kind === 'mesh') {
    p.args = geometryArgs(shape, raw.args, `${path}.args`);
    if (raw.color === undefined) fail(`${path}.color`, 'missing');
    p.color = color(raw.color, `${path}.color`);
    p.mat = raw.mat === undefined ? 'toon' : raw.mat;
    if (p.mat !== 'toon' && p.mat !== 'flat') fail(`${path}.mat`, 'should be "toon" or "flat"');
    p.opacity = num(raw.opacity, `${path}.opacity`, 0, 1, 1);
    if (raw.outline !== undefined && raw.outline !== false) {
      if (raw.outline === true) p.outline = { k: 1.03, color: 'line' };
      else {
        only(raw.outline, `${path}.outline`, ['k', 'color']);
        p.outline = { k: num(raw.outline.k, `${path}.outline.k`, 1, 1.5, 1.03), color: raw.outline.color === undefined ? 'line' : color(raw.outline.color, `${path}.outline.color`) };
      }
    }
  } else if (kind === 'eye') {
    p.size = vec(raw.size, `${path}.size`, 0.02, 1, [0.28, 0.32]);
    if (raw.iris === undefined) fail(`${path}.iris`, 'missing');
    p.iris = color(raw.iris, `${path}.iris`);
    p.round = bool(raw.round, `${path}.round`, false);
    p.white = raw.white === undefined ? '#ffffff' : color(raw.white, `${path}.white`);
    p.pupil = raw.pupil === undefined ? '#101014' : color(raw.pupil, `${path}.pupil`);
    p.rim = raw.rim === undefined ? '#141418' : color(raw.rim, `${path}.rim`);
  } else {
    if (depth >= LIMITS.depth) fail(path, `groups go at most ${LIMITS.depth} deep`);
    if (!Array.isArray(raw.parts)) fail(`${path}.parts`, 'should be a list of parts');
    p.parts = raw.parts.map((c, i) => part(c, `${path}.parts[${i}]`, depth + 1));
  }
  // a copy on the other side, with what's different about it
  if (raw.mirror !== undefined && raw.mirror !== false) {
    if (raw.mirror === true) p.mirror = {};
    else {
      only(raw.mirror, `${path}.mirror`, FIELDS[kind].filter((k) => k !== 'mirror' && k !== 'shape'));
      const twin = part({ ...raw, ...raw.mirror, mirror: undefined }, `${path}.mirror`, depth);
      p.mirror = Object.fromEntries(Object.keys(raw.mirror).map((k) => [k, twin[k]]));
    }
  }
  return p;
}

function rigOf(raw) {
  if (raw === undefined) raw = {};
  only(raw, 'rig', ['y', 'turn', 'gain', 'tilt', 'ears', 'hit']);
  const B = BASE_RIG;
  const ears = raw.ears === undefined ? {} : raw.ears;
  only(ears, 'rig.ears', ['rest', 'twitch', 'pet', 'joy', 'sad', 'flop']);
  const r = {
    y: num(raw.y, 'rig.y', -1, 1, B.y), turn: num(raw.turn, 'rig.turn', 0, 2, B.turn), gain: num(raw.gain, 'rig.gain', 0, 4, B.gain),
    tilt: num(raw.tilt, 'rig.tilt', 0, 1, B.tilt),
    ears: {
      rest: num(ears.rest, 'rig.ears.rest', -3.2, 3.2, B.ears.rest), twitch: num(ears.twitch, 'rig.ears.twitch', -3.2, 3.2, B.ears.twitch),
      pet: num(ears.pet, 'rig.ears.pet', -3.2, 3.2, B.ears.pet), joy: num(ears.joy, 'rig.ears.joy', -3.2, 3.2, B.ears.joy),
      sad: num(ears.sad, 'rig.ears.sad', -3.2, 3.2, B.ears.sad), flop: bool(ears.flop, 'rig.ears.flop', false),
    },
    hit: vec(raw.hit, 'rig.hit', 0, 1, B.hit),
  };
  if (r.hit[0] >= r.hit[2] || r.hit[1] >= r.hit[3]) fail('rig.hit', 'should be left, top, right, bottom with left < right and top < bottom');
  return r;
}

function palettesOf(raw) {
  if (!isObj(raw)) fail('palettes', 'should be an object');
  const keys = Object.keys(raw);
  if (!keys.length || keys.length > LIMITS.palettes) fail('palettes', `should have 1 to ${LIMITS.palettes}`);
  const out = {};
  for (const k of keys) {
    const path = `palettes.${k}`;
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(k)) fail(path, 'a palette\'s key is a-z, 0-9 and -, starting with a letter');
    const p = raw[k];
    only(p, path, ['name', 'colors', 'flags']);
    if (!isObj(p.colors)) fail(`${path}.colors`, 'should be an object');
    const ck = Object.keys(p.colors);
    if (!ck.length || ck.length > LIMITS.colors) fail(`${path}.colors`, `should have 1 to ${LIMITS.colors}`);
    const colors = {};
    for (const c of ck) {
      if (!KEY.test(c)) fail(`${path}.colors.${c}`, 'a colour\'s name is letters and digits, starting with a letter');
      if (typeof p.colors[c] !== 'string' || !HEX.test(p.colors[c])) fail(`${path}.colors.${c}`, 'should be "#rrggbb"');
      colors[c] = p.colors[c].toLowerCase();
    }
    const flags = p.flags === undefined ? [] : p.flags;
    if (!Array.isArray(flags) || flags.length > LIMITS.flags) fail(`${path}.flags`, `should be a list of up to ${LIMITS.flags}`);
    for (const f of flags) if (typeof f !== 'string' || !KEY.test(f)) fail(`${path}.flags`, 'a flag is letters and digits, starting with a letter');
    out[k] = { name: text(p.name, `${path}.name`, 40), colors, flags: flags.slice() };
  }
  return out;
}

// Every part as it's built: its mirror copies included (the copy's x, its y and z turns and its spin turned the other
// way, then what the recipe says is different about it).
function mirrorOf(p) {
  const m = { ...p, pos: [neg(p.pos[0]), p.pos[1], p.pos[2]], rot: [p.rot[0], neg(p.rot[1]), neg(p.rot[2])], spin: neg(p.spin), mirror: undefined };
  if (p.onHead) m.onHead = [neg(p.onHead[0]), p.onHead[1], p.onHead[2]];
  if (p.parts) m.parts = p.parts.map((c) => ({ ...mirrorOf(c), mirror: c.mirror }));
  return m;
}
function* expand(parts) {
  for (const p of parts) {
    yield p;
    if (p.mirror) yield { ...mirrorOf(p), ...p.mirror };
  }
}
const shows = (p, P) => (!p.if || p.if.every((k) => has(P.colors, k) || P.flags.includes(k))) && (!p.unless || !p.unless.some((k) => has(P.colors, k) || P.flags.includes(k)));
const resolve = (ref, P) => {
  for (const c of [].concat(ref)) {
    if (c[0] === '#') return parseInt(c.slice(1), 16);
    if (has(P.colors, c)) return parseInt(P.colors[c].slice(1), 16);
  }
  return null;
};

// How many vertices a shape with these numbers has (about), for the limit on the whole buddy.
function vertexCount(shape, a) {
  switch (shape) {
    case 'sphere': return (a[1] + 1) * (a[2] + 1);
    case 'cone': return (a[2] + 1) * (a[3] + 1) + 2 * (a[2] * 2 + 1);
    case 'cylinder': return (a[3] + 1) * (a[4] + 1) + 2 * (a[3] * 2 + 1);
    case 'capsule': return (a[3] + 1) * (2 * a[2] + a[4] + 1);
    case 'torus': return (a[2] + 1) * (a[3] + 1);
    case 'circle': return a[1] + 2;
    default: return 2 * ((a[3] + 1) * (a[4] + 1) + (a[3] + 1) * (a[5] + 1) + (a[4] + 1) * (a[5] + 1));
  }
}

// A recipe (an object, or its JSON text) checked: { ok: true, recipe } with every number in range and every default
// filled in, or { ok: false, error } saying what's wrong and where.
export function validate(input) {
  try {
    let raw = input;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (e) { fail('recipe', 'isn\'t JSON'); }
    }
    only(raw, 'recipe', ['format', 'id', 'name', 'author', 'version', 'licence', 'voice', 'headSize', 'rig', 'palettes', 'default', 'parts']);
    if (raw.format !== FORMAT) fail('format', typeof raw.format === 'number' && raw.format > FORMAT ? 'made for a newer Poni' : `should be ${FORMAT}`);
    if (typeof raw.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,39}$/.test(raw.id)) fail('id', 'should be 2 to 40 of a-z, 0-9 and -');
    if (typeof raw.version !== 'string' || !/^\d{1,4}(\.\d{1,4}){0,2}$/.test(raw.version)) fail('version', 'should be like 1.0.0');
    const r = {
      format: FORMAT, id: raw.id, name: text(raw.name, 'name', 40), author: text(raw.author, 'author', 60), version: raw.version,
      licence: raw.licence === undefined ? '' : text(raw.licence, 'licence', 200),
      voice: raw.voice === undefined ? 'plain' : raw.voice,
      headSize: vec(raw.headSize, 'headSize', 0.1, 4, [1, 1, 1]),
      rig: rigOf(raw.rig),
      palettes: palettesOf(raw.palettes),
    };
    if (!VOICES.includes(r.voice)) fail('voice', `should be one of ${VOICES.join(', ')}`);
    const keys = Object.keys(r.palettes);
    r.default = raw.default === undefined ? keys[0] : raw.default;
    if (!keys.includes(r.default)) fail('default', 'should be one of the palettes');
    if (!Array.isArray(raw.parts) || !raw.parts.length) fail('parts', 'should be a list of parts');
    r.parts = raw.parts.map((p, i) => part(p, `parts[${i}]`, 0));
    // the parts as they're built (mirror copies too): not too many, not too fine, and every colour in every palette
    const n = { parts: 0, ear: 0, tongue: 0, eye: 0 };
    const geos = new Map();
    const tally = (parts) => {
      for (const p of expand(parts)) {
        n.parts++;
        if (p.shape === 'eye') { n.eye++; geos.set('eye', vertexCount('sphere', [1, 48, 32])); }
        else if (p.args) geos.set(`${p.shape}:${p.args.join(',')}`, vertexCount(p.shape, p.args));
        if (p.role) n[p.role]++;
        if (p.parts) tally(p.parts);
      }
    };
    tally(r.parts);
    if (n.parts > LIMITS.parts) fail('parts', `${n.parts} parts with the mirror copies; at most ${LIMITS.parts}`);
    const vertices = [...geos.values()].reduce((a, b) => a + b, 0);
    if (vertices > LIMITS.vertices) fail('parts', `the shapes add up to ${vertices} points; at most ${LIMITS.vertices}`);
    if (n.ear > LIMITS.ears) fail('parts', `${n.ear} ears; at most ${LIMITS.ears}`);
    if (n.eye > LIMITS.eyes) fail('parts', `${n.eye} eyes; at most ${LIMITS.eyes}`);
    if (n.tongue > 1) fail('parts', 'more than one tongue');
    const check = (parts, path, P, key) => parts.forEach((p, i) => {
      const copies = [[p, `${path}[${i}]`]];
      if (p.mirror) copies.push([{ ...mirrorOf(p), ...p.mirror }, `${path}[${i}] (its mirror copy)`]);
      for (const [q, at] of copies) {
        if (!shows(q, P)) continue;
        for (const ref of [q.color, q.outline && q.outline.color, q.iris, q.white, q.pupil, q.rim]) {
          if (ref && resolve(ref, P) === null) fail(at, `palette "${key}" has no colour ${JSON.stringify(ref)}`);
        }
        if (q.parts) check(q.parts, `${at}.parts`, P, key);
      }
    });
    for (const k of keys) check(r.parts, 'parts', r.palettes[k], k);
    return { ok: true, recipe: r };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, error: e.message };
    throw e;
  }
}

// ------------------------------------------------------------------ the buddy, built
function toonGradient(THREE) {
  const data = new Uint8Array([90, 170, 255]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.needsUpdate = true;
  return tex;
}

// A spot on the head's surface (an ellipsoid a × b × c), `out` above it and facing out: for marks and specks that
// lie on it.
function onHead(THREE, x, y, a, b, c, out) {
  const z = c * Math.sqrt(Math.max(0, 1 - (x / a) ** 2 - (y / b) ** 2));
  const n = new THREE.Vector3(x / (a * a), y / (b * b), z / (c * c)).normalize();
  const ry = Math.asin(n.x);
  return { pos: [x + n.x * out, y + n.y * out, z + n.z * out], rot: [Math.asin(Math.max(-1, Math.min(1, -n.y / Math.cos(ry)))), ry, 0] };
}

// A checked recipe in one of its palettes (else its default one): { group, head, eyes, ears, tongue, rig, palette,
// voice }. Everything hangs off `head`, which turns; `group` is what goes in the scene.
export function build(THREE, recipe, paletteKey) {
  const key = has(recipe.palettes, paletteKey) ? paletteKey : recipe.default;
  const P = recipe.palettes[key];
  const grad = toonGradient(THREE);
  // one material per colour (and look), shared by the parts that have it
  const mats = new Map();
  const material = (kind, color, opacity = 1, back = false) => {
    const id = `${kind}|${color}|${opacity}|${back}`;
    if (!mats.has(id)) {
      const o = { color };
      if (opacity < 1) { o.transparent = true; o.opacity = opacity; }
      if (back) o.side = THREE.BackSide;
      mats.set(id, kind === 'toon' ? new THREE.MeshToonMaterial({ ...o, gradientMap: grad }) : new THREE.MeshBasicMaterial(o));
    }
    return mats.get(id);
  };
  const geos = new Map();
  const geometry = (shape, a) => {
    const id = `${shape}:${a.join(',')}`;
    if (!geos.has(id)) {
      const G = { sphere: THREE.SphereGeometry, cone: THREE.ConeGeometry, capsule: THREE.CapsuleGeometry, cylinder: THREE.CylinderGeometry, torus: THREE.TorusGeometry, circle: THREE.CircleGeometry, box: THREE.BoxGeometry }[shape];
      geos.set(id, new G(...a));
    }
    return geos.get(id);
  };
  const sphere = () => geometry('sphere', ARGS.sphere.map(([, d]) => d));
  const color = (ref) => resolve(ref, P);
  const place = (o, p) => {
    if (p.onHead) {
      const h = onHead(THREE, p.onHead[0], p.onHead[1], ...recipe.headSize, p.onHead[2]);
      o.position.set(...h.pos); o.rotation.set(...h.rot);
    } else { o.position.set(...p.pos); o.rotation.set(...p.rot); }
    o.scale.set(...p.scale);
    if (p.spin) o.rotateZ(p.spin);
  };
  const outline = (m, k, mat) => {
    const o = new THREE.Mesh(m.geometry, mat);
    o.scale.setScalar(k);
    m.add(o);
    return m;
  };
  const mesh = (geo, mat, pos, scale) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...pos); m.scale.set(...scale);
    return m;
  };
  const head = new THREE.Group();
  const eyes = []; const ears = []; let tongue = null;

  // An eye: its white, an iris with a pupil (a cat's slit, or round) and two glints, `w` × `h` big (the cat's are
  // 0.28 × 0.32). The iris moves with the mouse (`reach`: as far as the eye is big), the pupil widens up close.
  const eye = (p) => {
    const [w, h] = p.size;
    const e = new THREE.Group();
    place(e, p);
    const white = outline(mesh(sphere(), material('flat', color(p.white)), [0, 0, 0], [w, h, 0.14]), 1.1, material('flat', color(p.rim), 1, true));
    const ir = new THREE.Group();
    ir.add(mesh(sphere(), material('flat', color(p.iris)), [0, 0, 0.07], [w * 0.82, h * 0.84, 0.09]));
    const pupil = mesh(sphere(), material('flat', color(p.pupil)), [0, 0, 0.13], p.round ? [w * 0.46, h * 0.46, 0.05] : [w * 0.43, h * 0.66, 0.05]);
    ir.add(pupil);
    ir.add(mesh(sphere(), material('flat', 0xffffff), [w * 0.29, h * 0.31, 0.18], [w * 0.21, w * 0.21, 0.02]));
    ir.add(mesh(sphere(), material('flat', 0xffffff), [-w * 0.25, -h * 0.28, 0.18], [w * 0.11, w * 0.11, 0.01]));
    e.add(white, ir);
    e.userData = { iris: ir, pupil, round: p.round, reach: w / 0.28, base: pupil.scale.clone(), sy: e.scale.y };
    eyes.push(e);
    return e;
  };
  const make = (p) => {
    let o;
    if (p.shape === 'eye') return eye(p);
    if (p.shape === 'group') {
      o = new THREE.Group();
      place(o, p);
      for (const c of expand(p.parts)) if (shows(c, P)) o.add(make(c));
    } else {
      o = new THREE.Mesh(geometry(p.shape, p.args), material(p.mat, color(p.color), p.opacity));
      place(o, p);
      if (p.outline) outline(o, p.outline.k, material('flat', color(p.outline.color), 1, true));
    }
    // an ear turns at its base, by the rig (its side's way), so its own turn round z is the rig's at rest
    if (p.role === 'ear') {
      const side = (p.onHead ? p.onHead[0] : p.pos[0]) < 0 ? -1 : 1;
      o.rotation.z = side * recipe.rig.ears.rest;
      o.userData.side = side; o.userData.v = 0;
      ears.push(o);
    }
    if (p.role === 'tongue') { o.userData.y = o.scale.y; tongue = o; }
    return o;
  };
  for (const p of expand(recipe.parts)) if (shows(p, P)) head.add(make(p));
  const group = new THREE.Group();
  group.add(head);
  group.position.y = recipe.rig.y;
  return { group, head, eyes, ears, tongue, rig: recipe.rig, palette: key, voice: recipe.voice };
}

// The light and the camera it's seen with (in Poni and in the Studio alike).
export function stage(THREE, b) {
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 2.2);
  key.position.set(2.5, 3, 5);
  scene.add(key, b.group);
  return scene;
}
export function camera(THREE) {
  const c = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  c.position.set(0, 0.2, 7.4);
  c.lookAt(0, 0.15, 0);
  return c;
}
// what a buddy used on the graphics card
export function dispose(scene) {
  scene.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    for (const m of [].concat(o.material || [])) { if (m.gradientMap) m.gradientMap.dispose(); m.dispose(); }
  });
}

// ------------------------------------------------------------------ how it moves
// Where it is in its moves, eased frame by frame (one per buddy shown; it outlives a change of character).
export const newLook = () => ({ yaw: 0, pitch: 0, ex: 0, ey: 0, pupil: 0.55, lid: 1, tilt: 0 });

// Where the head turns. `d.at`: the mouse from its head in px ({ x, y }, y down), or nothing to stay as it is. The
// head turns, the eyes do the rest (the mouse is usually below it, so the head's pitch stays small).
export function heading(rig, look, d) {
  let yaw = d.at ? clamp(Math.atan(d.at.x / 600) * rig.gain, -rig.turn, rig.turn) : look.yaw;
  let pitch = d.at ? clamp(Math.atan(d.at.y / 1100) * 0.8, -0.2, 0.3) : look.pitch;
  if (d.idle) { yaw = 0; pitch = 0.28; }
  if (d.thinking) { yaw = 0.3; pitch = -0.16; }
  if (d.sad) { yaw *= 0.3; pitch = 0.24; }
  return { yaw, pitch };
}

// One frame: what it does now (`d`, from cat.js tick or the Studio's buttons) eased into `look` and put on the
// built buddy `b`. d: { t (ms, for the wobbles), at, idle (asleep), sway (dozing off), thinking, sad, music, near
// (the mouse is close), petted, blink, squint (happy), hop (0…1 through an answer's hop, else -1), twitch (the
// twitching ear's index, else -1) }. Returns what the frame shows, to draw only when that changed.
export function pose(b, look, d) {
  const { head, eyes, ears, tongue, rig } = b;
  const t = d.t;
  const aim = heading(rig, look, d);
  look.yaw = ease(look.yaw, aim.yaw, 0.14);
  look.pitch = ease(look.pitch, aim.pitch, 0.14);
  // thinking: the eyes wander from side to side, as if looking for the answer
  look.ex = ease(look.ex, d.idle ? 0 : d.thinking ? 0.02 + Math.sin(t / 520) * 0.05 : d.at ? clamp(d.at.x / 240, -1, 1) * 0.065 : look.ex, 0.25);
  look.ey = ease(look.ey, d.idle ? 0 : d.thinking ? 0.06 : d.at ? -clamp(d.at.y / 240, -1, 1) * 0.06 : look.ey, 0.25);
  look.pupil = ease(look.pupil, d.near || d.petted ? 1.55 : 0.6, 0.12);
  // an owl tips its head at a mouse that comes close
  look.tilt = ease(look.tilt, rig.tilt && d.near && !d.petted && !d.idle && !d.thinking ? rig.tilt * (d.at && d.at.x < 0 ? 1 : -1) : 0, 0.08);
  // blinking / sleeping / happy squint
  let lid = d.blink ? 0.08 : 1;
  if (d.idle) lid = 0.06;
  else if (d.squint) lid = 0.3;
  look.lid = ease(look.lid, lid, lid < look.lid ? 0.55 : 0.3);
  // dozing off it sways a while, then sleeps still (eased back, no jump)
  look.sway = ease(look.sway || 0, d.sway ? Math.sin(t / 900) * 0.05 : 0, 0.2);

  head.rotation.y = look.yaw;
  head.rotation.x = look.pitch;
  head.rotation.z = -look.yaw * 0.18 + look.tilt + look.sway;
  // bob along when music is playing; nod slowly while thinking
  if (d.thinking) {
    head.rotation.z += Math.sin(t / 380) * 0.09;
    head.position.y = Math.abs(Math.sin(t / 380)) * 0.04;
  } else if (d.music) {
    head.rotation.z += Math.sin(t / 1000 * Math.PI * 2 * 1.9) * 0.07;
    head.position.y = Math.abs(Math.sin(t / 1000 * Math.PI * 1.9)) * 0.06;
  } else head.position.y = ease(head.position.y, d.idle ? -0.06 : 0, 0.1);
  // found it: a quick hop
  const hop = d.hop >= 0;
  if (hop) head.position.y = Math.sin(d.hop * Math.PI) * 0.2;

  for (const e of eyes) {
    const u = e.userData;
    e.scale.y = u.sy * look.lid;
    u.iris.position.x = look.ex * u.reach;
    u.iris.position.y = look.ey * u.reach;
    // a cat's slit opens wide up close; a round pupil grows a little
    if (!u.round) u.pupil.scale.x = 0.11 * look.pupil * u.reach;
    else { const k = 0.8 + (look.pupil - 0.6) * 0.3; u.pupil.scale.set(u.base.x * k, u.base.y * k, u.base.z); }
  }

  // ear twitch (the owl's tufts too); floppy ears hang and swing after the head
  const E = rig.ears;
  const bounce = head.position.y - (look.headY ?? head.position.y);
  look.headY = head.position.y;
  ears.forEach((ear, i) => {
    const u = ear.userData;
    const s = u.side;
    // perked up when an answer is in, drooping after a failed one
    const target = s * (E.rest + (d.twitch === i ? E.twitch : 0) + (d.petted ? E.pet : 0) + (hop ? E.joy : 0) + (d.sad ? E.sad : 0));
    if (!E.flop) { ear.rotation.z = ease(ear.rotation.z, target, 0.35); return; }
    // a floppy ear: a spring towards hanging straight down whichever way the head leans, a little behind as it
    // turns, and flapping up as the head bobs down
    u.v = u.v * 0.8 + (target - head.rotation.z * 0.85 - look.yaw * 0.35 - ear.rotation.z) * 0.16 - s * bounce * 3;
    ear.rotation.z += u.v;
  });
  // a tongue pants (bobs) when it's happy or there's music, and is nearly in while it dozes
  if (tongue) {
    const happy = d.petted || hop || d.music;
    tongue.scale.y = tongue.userData.y * (d.idle ? 0.55 : happy ? 1 + Math.sin(t / 70) * 0.14 : 1);
  }
  return [look.yaw, look.pitch, look.ex, look.ey, look.pupil, look.lid, look.tilt, head.rotation.z, head.position.y, tongue ? tongue.scale.y : 0, ...ears.map((e) => e.rotation.z)];
}
