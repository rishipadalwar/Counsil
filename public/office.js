// The 3D office: rooms, furniture and little robots, one robot per hired model.
// app.js tells it who sits where and what each robot is doing; it handles the walking and the drawing.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { colorFor } from './colors.js';

const esc = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const pick = a => a[Math.floor(Math.random() * a.length)];
const wrap = x => Math.atan2(Math.sin(x), Math.cos(x));

/* ---------- layout ---------- */
const ROLE_KEYS = ['research', 'dev', 'test', 'design', 'review', 'pm'];
const R = {
  lobby: { name: 'Model lobby', x1: -22, x2: -12, z1: -12, z2: 12, door: [-12, 0], floor: 0xcfe0f3, lab: [-21.5, -10.6] },
  research: { x1: -12, x2: -4, z1: -12, z2: -2, door: [-8, -2], floor: 0xc6ecd6, cab: 1 },
  dev: { x1: -4, x2: 4, z1: -12, z2: -2, door: [0, -2], floor: 0xddd2f8, cab: 1 },
  test: { x1: 4, x2: 12, z1: -12, z2: -2, door: [8, -2], floor: 0xfbe49c, cab: 1 },
  design: { x1: -12, x2: -4, z1: 2, z2: 12, door: [-8, 2], floor: 0xf9cddf, cab: 1 },
  review: { x1: -4, x2: 4, z1: 2, z2: 12, door: [0, 2], floor: 0xbce6ee, cab: 1 },
  pm: { x1: 4, x2: 12, z1: 2, z2: 12, door: [8, 2], floor: 0xffd2ab, cab: 1 },
  meet: { name: 'Meeting room', x1: 12, x2: 24, z1: -12, z2: 12, door: [12, 0], floor: 0xe0bd93, lab: [13.2, -10.6] },
  hall: { x1: -12, x2: 12, z1: -2, z2: 2, floor: 0xf4ece2 },
};

export class Office {
  constructor(stageEl, labelsEl, { onRoom, onDrop, roomTitle }) {
    this.stage = stageEl; this.labelsEl = labelsEl;
    this.onRoom = onRoom; this.onDrop = onDrop; this.roomTitle = roomTitle;
    this.agents = new Map();   // modelId -> agent
    this.seatOf = {};          // roleKey -> modelId
    this.working = {};         // roleKey -> 'thinking' | 'typing'
    this.meetingOn = false;
    this.simT = 0; this.timers = [];
    this.paused = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.deskSpots = {}; this.visitSpots = {}; this.seats = {}; this.screens = {}; this.blinkers = [];
    this.lobbySpots = [];
    for (let row = 0; row < 6; row++) for (let col = 0; col < 3; col++)
      this.lobbySpots.push({ room: 'lobby', x: -20 + col * 2.8 + (row % 2) * .6, z: -8 + row * 2.9, yaw: Math.PI / 2, approach: [] });
    this.nextWander = 3; this.nextBreak = 7; this.nextStretch = 20;
    this.#setup();
  }

  /* ===== public API ===== */
  // roles: {key:{modelId,name}}, lobby: [{id,label,model,provider}]
  setRoster(roles, lobby) {
    this.roles = roles;
    const ids = new Set(lobby.map(m => m.id));
    for (const [id, a] of this.agents) if (!ids.has(id)) this.#removeAgent(a);
    for (const m of lobby) {
      const a = this.agents.get(m.id);
      if (a) { a.label = m.label; continue; }
      const role = ROLE_KEYS.find(k => roles[k].modelId === m.id);
      const spot = role ? this.deskSpots[role] : this.lobbySpots.find(s => !s.occ && !s.res);
      if (spot) this.#addAgent(m, spot);
    }
    // Move people to their new seats.
    this.seatOf = {};
    for (const k of ROLE_KEYS) if (roles[k].modelId) this.seatOf[k] = roles[k].modelId;
    for (const a of this.agents.values()) {
      const role = ROLE_KEYS.find(k => this.seatOf[k] === a.id) || null;
      if (role === a.role) continue;
      a.role = role;
      if (this.meetingOn) continue;
      const dest = role ? this.deskSpots[role] : this.lobbySpots.find(s => !s.occ && !s.res);
      if (dest) this.#goTo(a, dest, role ? '→ ' + roles[role].name + ' desk' : '→ Lobby');
    }
    this.#roomSubs();
  }
  setWorking(key, mode) { if (mode) this.working[key] = mode; else delete this.working[key]; }
  say(key, text, secs = 4) { const a = this.#staff(key); if (a) this.#say(a, text, secs); }
  live(key, text) { const a = this.#staff(key); if (a) { a.live = text; } }
  // Walk from one desk to another and back, to show a handoff.
  visit(fromKey, toKey, line) {
    const A = this.#staff(fromKey); if (!A || this.meetingOn) return;
    const spot = this.visitSpots[toKey];
    A.queue = [];
    A.queue.push({ go: spot, status: '→ ' + this.roles[toKey].name }, { fn: () => this.#say(A, line, 3) }, { wait: 3.5 }, { go: this.deskSpots[fromKey], status: '→ desk' });
  }
  startMeeting(keys) {
    this.meetingOn = true;
    const staff = keys.map(k => this.#staff(k)).filter(Boolean);
    const pm = this.#staff('pm'); if (pm) this.#say(pm, 'Meeting in the meeting room, everyone!', 2.5);
    return new Promise(resolve => {
      let n = 0;
      if (!staff.length) return resolve();
      staff.forEach(a => { a.queue = []; a.queue.push({ go: this.seats[a.role], status: '→ Meeting' }, { fn: () => { if (++n === staff.length) resolve(); } }); });
      setTimeout(resolve, 12000); // don't keep the meeting waiting on a slow walker
    });
  }
  endMeeting() {
    this.meetingOn = false;
    for (const a of this.agents.values()) {
      a.live = '';
      if (a.role) { a.queue = []; this.#goTo(a, this.deskSpots[a.role], '→ desk'); }
    }
  }
  setPaused(p) { this.paused = p; }
  // Shift the view left so the side panel doesn't hide the office.
  setInset(px) { if (px === this.inset) return; this.inset = px; this.#applyInset(); }
  #applyInset() { if (this.inset) this.camera.setViewOffset(this.W, this.H, this.inset / 2, 0, this.W, this.H); else this.camera.clearViewOffset(); }
  home() { this.#home(); }
  setDark(d) { this.hemi.intensity = d ? 1.2 : 2.0; this.sun.intensity = d ? 1.4 : 2.2; this.sun.color.set(d ? 0xc9c4ff : 0xfff4e6); }

  /* ===== scene ===== */
  #setup() {
    const renderer = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
    this.stage.appendChild(renderer.domElement);
    const scene = this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, .5, 400);
    const controls = this.controls = new OrbitControls(this.camera, renderer.domElement);
    controls.enableDamping = true; controls.maxPolarAngle = 1.3; controls.minDistance = 8; controls.maxDistance = 110;
    this.hemi = new THREE.HemisphereLight(0xffffff, 0xd9a982, 2.0); scene.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xfff4e6, 2.2);
    sun.position.set(-18, 34, 22); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 3;
    Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 30, bottom: -30, near: 1, far: 100 }); sun.shadow.bias = -.0006;
    scene.add(sun);
    this.#build();
    this.#labels();
    this.#picking();
    const resize = () => {
      const p = this.W / this.H < .9;
      this.W = this.stage.clientWidth || innerWidth; this.H = this.stage.clientHeight || innerHeight;
      renderer.setSize(this.W, this.H); this.camera.aspect = this.W / this.H; this.camera.updateProjectionMatrix(); this.#applyInset();
      if (p !== this.W / this.H < .9) this.#home();
    };
    addEventListener('resize', resize); resize(); this.#home();
    let last = performance.now();
    const frame = now => {
      requestAnimationFrame(frame);
      let dt = Math.min(.05, (now - last) / 1000); last = now;
      if (this.paused) dt = 0;
      this.#tick(dt);
      controls.update(); renderer.render(scene, this.camera); this.#placeLabels();
    };
    requestAnimationFrame(frame);
  }

  #build() {
    const scene = this.scene, mats = {};
    const M = (c, o) => { const k = c + JSON.stringify(o || {}); return mats[k] || (mats[k] = new THREE.MeshStandardMaterial(Object.assign({ color: c, roughness: .82 }, o))); };
    this.M = M;
    const box = this.box = (w, h, d, c, x, y, z, p = scene, m) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m || M(c)); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; p.add(o); return o; };
    const cyl = this.cyl = (rt, rb, h, c, x, y, z, p = scene, seg = 18) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), M(c)); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; p.add(o); return o; };
    const grp = (x, z, yaw = 0) => { const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = yaw; scene.add(g); return g; };

    box(46.8, 1, 24.8, 0xf1e3d3, 1, -.5, 0); box(47.4, .35, 25.4, 0x8d6650, 1, -1.15, 0);
    this.pickables = [];
    for (const k in R) {
      const r = R[k], w = r.x2 - r.x1, d = r.z2 - r.z1;
      const f = box(w - .04, .06, d - .04, r.floor, (r.x1 + r.x2) / 2, .03, (r.z1 + r.z2) / 2);
      f.castShadow = false; f.userData.room = k; this.pickables.push(f);
    }
    const wall = (x1, z1, x2, z2, gaps = [], H = 1.3) => {
      const hz = z1 === z2; let s = hz ? x1 : z1; const e = hz ? x2 : z2, segs = [];
      gaps.forEach(([c, w]) => { segs.push([s, c - w / 2]); s = c + w / 2; }); segs.push([s, e]);
      segs.forEach(([p, q]) => { if (q - p < .05) return; const L = q - p, m = (p + q) / 2; hz ? box(L + .22, H, .22, 0xfffaf3, m, H / 2, z1) : box(.22, H, L, 0xfffaf3, x1, H / 2, m); });
    };
    wall(-22, -12, 24, -12); wall(-22, 12, 24, 12, [], .55); wall(-22, -12, -22, 12); wall(24, -12, 24, 12);
    const doors = [[-8, 2.2], [0, 2.2], [8, 2.2]]; wall(-12, -2, 12, -2, doors); wall(-12, 2, 12, 2, doors);
    wall(-4, -12, -4, -2); wall(4, -12, 4, -2); wall(-4, 2, -4, 12); wall(4, 2, 4, 12); wall(-12, -12, -12, 12, [[0, 4]]); wall(12, -12, 12, 12, [[0, 4]]);

    const chair = (x, z, yaw, c = 0x3d3548) => { const g = grp(x, z, yaw); box(.56, .08, .56, c, 0, .48, 0, g); cyl(.05, .05, .44, 0x222222, 0, .24, 0, g, 8); box(.56, .6, .08, c, 0, .82, -.28, g); return g; };
    const plant = (x, z, s = 1) => { cyl(.28 * s, .22 * s, .5 * s, 0xc96a45, x, .25 * s, z); const f = new THREE.Mesh(new THREE.IcosahedronGeometry(.55 * s, 0), M(0x4f9d5a, { flatShading: true })); f.position.set(x, .95 * s, z); f.castShadow = true; scene.add(f); };
    const desk = (x, z, yaw, key) => {
      const g = grp(x, z, yaw); box(1.9, .08, .95, 0xc0926a, 0, .78, 0, g);
      for (const sx of [-.85, .85]) for (const sz of [-.4, .4]) box(.07, .76, .07, 0x6b4f3a, sx, .38, sz, g);
      box(.1, .35, .1, 0x2b2b33, 0, .98, -.28, g); box(1.05, .62, .06, 0x2b2b33, 0, 1.36, -.28, g); box(.72, .03, .22, 0xf2f2f2, 0, .835, .15, g);
      const sm = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: .7, roughness: .4 });
      const s = new THREE.Mesh(new THREE.PlaneGeometry(.94, .52), sm); s.position.set(0, 1.36, -.245); g.add(s); this.screens[key] = sm;
      if (key === 'dev') { const s2 = box(.8, .5, .05, 0x2b2b33, .78, 1.3, -.2, g); s2.rotation.y = -.35; }
      box(.3, .02, .24, 0xffffff, -.62, .83, .18, g);
    };
    const shelf = (x, z, yaw) => { const g = grp(x, z, yaw); box(1.6, 1.9, .45, 0x9a6b4a, 0, .95, 0, g); for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) box(.18, .42, .32, [0xe2553f, 0x3b82f6, 0xf2b100, 0x10a37f, 0xffffff, 0xa855f7][(i + r) % 6], -.6 + i * .24, .32 + r * .58, .04, g); };
    const board = (x, z, yaw, notes) => { const g = grp(x, z, yaw); box(2.2, 1.3, .08, 0xffffff, 0, 1.55, 0, g); cyl(.04, .04, .9, 0x555555, -.9, .45, 0, g, 6); cyl(.04, .04, .9, 0x555555, .9, .45, 0, g, 6); notes.forEach(([nx, ny, c]) => box(.32, .28, .04, c, nx, ny, .06, g)); };
    const rack = (x, z, yaw) => { const g = grp(x, z, yaw); box(.9, 1.9, .7, 0x2d2f3a, 0, .95, 0, g); for (let i = 0; i < 6; i++) { const m = new THREE.MeshStandardMaterial({ color: 0x111111, emissive: i % 2 ? 0x29e07a : 0xffb020, emissiveIntensity: 1 }); const l = new THREE.Mesh(new THREE.BoxGeometry(.1, .06, .02), m); l.position.set(.3, .35 + i * .25, .36); g.add(l); this.blinkers.push(m); } };
    const sofa = (x, z, yaw, c) => { const g = grp(x, z, yaw); box(2.4, .42, .9, c, 0, .3, 0, g); box(2.4, .6, .22, c, 0, .75, -.38, g); box(.22, .55, .9, c, -1.1, .5, 0, g); box(.22, .55, .9, c, 1.1, .5, 0, g); };

    ROLE_KEYS.forEach(k => {
      const r = R[k], cx = (r.x1 + r.x2) / 2, top = r.z2 <= 0, cz = top ? -8 : 8, sg = top ? 1 : -1;
      desk(cx + 1.65, cz, -Math.PI / 2, k); chair(cx + .62, cz, Math.PI / 2);
      this.deskSpots[k] = { room: k, x: cx + .62, z: cz, yaw: Math.PI / 2, sit: 1, approach: [] };
      const vx = cx + .5, vz = cz + 1.7 * sg;
      this.visitSpots[k] = { room: k, x: vx, z: vz, yaw: Math.atan2(cx + .62 - vx, cz - vz), approach: [], kind: 'visit' };
      r.lab = [r.x1 + .5, top ? -3.4 : 10.9];
      const px = cx - 2.5, pz = top ? -10.9 : 3.1, py = top ? 0 : Math.PI;
      if (k === 'research' || k === 'review') shelf(px, pz, py);
      if (k === 'test') { rack(px, pz, py); rack(px + 1, pz, py); }
      if (k === 'design') board(px + .5, pz, py, [[-.7, 1.8, 0xff8fb1], [-.2, 1.75, 0x7dd3fc], [.35, 1.85, 0xfde047], [-.4, 1.3, 0xa7f3d0], [.5, 1.3, 0xff8fb1]]);
      if (k === 'pm') board(px + .5, pz, py, [[-.8, 1.9, 0xfde047], [-.8, 1.5, 0xfde047], [-.1, 1.9, 0x7dd3fc], [.6, 1.9, 0xa7f3d0], [.6, 1.5, 0xa7f3d0], [.6, 1.1, 0xa7f3d0]]);
      if (k === 'dev') plant(px, pz, 1);
      plant(r.x2 - .7, top ? -11.2 : 11.2, .8);
    });

    // meeting room: PM at the head, up to 3 seats per side
    const t = cyl(1, 1, .1, 0xa9744d, 18, .8, 0, scene, 40); t.scale.set(4, 1, 1.75);
    const leg = cyl(.25, .4, .75, 0x6b4f3a, 18, .38, 0); leg.scale.set(5, 1, 1);
    const sx = [15.5, 18, 20.5];
    this.seats.pm = { room: 'meet', x: 22.8, z: 0, yaw: -Math.PI / 2, sit: 1, approach: [[13.3, 4.6], [22.8, 4.6]] };
    ['research', 'dev', 'test'].forEach((k, i) => this.seats[k] = { room: 'meet', x: sx[i], z: -2.8, yaw: 0, sit: 1, approach: [[13.3, -4.6], [sx[i], -4.6]] });
    ['design', 'review'].forEach((k, i) => this.seats[k] = { room: 'meet', x: sx[i], z: 2.8, yaw: Math.PI, sit: 1, approach: [[13.3, 4.6], [sx[i], 4.6]] });
    chair(sx[2], 2.8, Math.PI); Object.values(this.seats).forEach(s => chair(s.x, s.z, s.yaw, 0x6b3d8f));
    plant(23.2, -11.2); plant(13, 11.2); plant(23.2, 11.2);
    [0xe2553f, 0x3b82f6].forEach((c, i) => { const b = new THREE.Mesh(new THREE.SphereGeometry(.6, 14, 10), M(c)); b.scale.y = .6; b.position.set(20 + i * 1.6, .35, 9.8); b.castShadow = true; scene.add(b); });
    // lobby
    sofa(-19.5, 10.9, Math.PI, 0x5b6fd6); sofa(-15.5, 10.9, Math.PI, 0x5b6fd6);
    box(1, 1.05, 3.2, 0xffffff, -21.2, .53, 0); box(1.1, .06, 3.3, 0xe2553f, -21.2, 1.08, 0);
    { const rug = cyl(3.2, 3.2, .03, 0xf0d9ff, -17, .07, -1); rug.scale.z = 1.6; rug.castShadow = false; }
    plant(-21.2, -11.2); plant(-12.8, -11.2, .8); plant(-21.2, 11.2);

    const signs = () => this.#signs();
    (document.fonts?.load ? Promise.race([document.fonts.load('600 40px Fredoka'), new Promise(r => setTimeout(r, 1500))]) : Promise.resolve()).then(signs, signs);
  }

  #signMat(lines, w, h, bg, fg) {
    const c = document.createElement('canvas'); c.width = 1024; c.height = Math.round(1024 * h / w);
    const x = c.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); x.fillStyle = fg; x.textBaseline = 'middle';
    lines.forEach(([t, s, y, f]) => { x.font = `${f || 600} ${s}px Fredoka, sans-serif`; x.fillText(t, 48, y * c.height); });
    const tx = new THREE.CanvasTexture(c); tx.anisotropy = 4; tx.colorSpace = THREE.SRGBColorSpace;
    return { mat: new THREE.MeshStandardMaterial({ map: tx, roughness: .6, emissive: 0xffffff, emissiveMap: tx, emissiveIntensity: .25 }), canvas: c, ctx: x, tx };
  }
  #signs() {
    const M = this.M, scene = this.scene;
    const s1 = this.#signMat([['Meeting room', 110, .3], ['No meeting yet', 64, .6, 500], ['PM chairs', 54, .82, 500]], 5.2, 2.4, '#2a1d1a', '#fff');
    this.meetSign = s1;
    const m1 = new THREE.Mesh(new THREE.BoxGeometry(5.2, 2.4, .12), [M(0x222222), M(0x222222), M(0x222222), M(0x222222), s1.mat, M(0x222222)]);
    m1.position.set(18, 1.95, -11.55); m1.castShadow = true; scene.add(m1);
    this.cyl(.06, .06, 1, 0x444444, 16, .5, -11.55, scene, 6); this.cyl(.06, .06, 1, 0x444444, 20, .5, -11.55, scene, 6);
    const s2 = this.#signMat([['Model lobby', 120, .38], ['OpenRouter · Ollama', 64, .72, 500]], 5, 1.6, '#e2553f', '#fff');
    const m2 = new THREE.Mesh(new THREE.BoxGeometry(5, 1.6, .12), [M(0xe2553f), M(0xe2553f), M(0xe2553f), M(0xe2553f), s2.mat, M(0xe2553f)]);
    m2.position.set(-17, 1.7, -11.55); m2.castShadow = true; scene.add(m2);
    this.cyl(.06, .06, .9, 0x444444, -18.6, .45, -11.55, scene, 6); this.cyl(.06, .06, .9, 0x444444, -15.4, .45, -11.55, scene, 6);
    if (this.pendingSign) this.setMeetingSign(...this.pendingSign);
  }
  setMeetingSign(topic, sub) {
    const s = this.meetSign; if (!s) { this.pendingSign = [topic, sub]; return; }
    const x = s.ctx, c = s.canvas;
    x.fillStyle = '#2a1d1a'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#fff'; x.textBaseline = 'middle';
    x.font = '600 110px Fredoka, sans-serif'; x.fillText('Meeting room', 48, .3 * c.height);
    x.font = '500 64px Fredoka, sans-serif';
    let t = topic || 'No meeting yet'; while (x.measureText(t).width > c.width - 96 && t.length > 4) t = t.slice(0, -2);
    if (t !== (topic || 'No meeting yet')) t = t.trim() + '…';
    x.fillText(t, 48, .6 * c.height);
    x.font = '500 54px Fredoka, sans-serif'; x.fillText(sub || 'PM chairs', 48, .82 * c.height);
    s.tx.needsUpdate = true;
  }

  /* ===== robots ===== */
  #makeBot(hex) {
    const c = new THREE.Color(hex), g = new THREE.Group(), body = new THREE.Group(); g.add(body); g.scale.setScalar(1.25); this.scene.add(g);
    const box = this.box, cyl = this.cyl;
    const legs = [-.14, .14].map(x => { const p = new THREE.Group(); p.position.set(x, .62, 0); box(.18, .62, .2, 0x3a3442, 0, -.31, 0, p); body.add(p); return p; });
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(.28, .34, .74, 18), new THREE.MeshStandardMaterial({ color: c, roughness: .7 }));
    torso.position.y = .99; torso.castShadow = true; body.add(torso);
    const armMat = torso.material;
    const arms = [-.42, .42].map(x => { const p = new THREE.Group(); p.position.set(x, 1.28, 0); box(.13, .52, .13, 0, 0, -.24, 0, p, armMat); body.add(p); return p; });
    const head = new THREE.Group(); head.position.y = 1.66; body.add(head); box(.64, .5, .54, 0xf6f2ec, 0, 0, 0, head);
    const vm = new THREE.MeshStandardMaterial({ color: 0x15131c, emissive: c, emissiveIntensity: .9, roughness: .3 });
    box(.52, .18, .04, 0, 0, .02, .28, head, vm);
    cyl(.025, .025, .25, 0x555555, 0, .37, 0, head, 6);
    const ant = new THREE.Mesh(new THREE.SphereGeometry(.08, 10, 8), new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: .6 }));
    ant.position.y = .52; head.add(ant);
    return { g, body, legs, arms, head, vm };
  }
  #addAgent(m, spot) {
    const color = colorFor(m);
    const a = { id: m.id, label: m.label, color, role: null, bot: this.#makeBot(color), spot, queue: [], path: [], wait: 0, say: '', sayUntil: 0, live: '', status: '', breakUntil: 0, seed: Math.random() * 9 };
    a.role = ROLE_KEYS.find(k => this.roles[k].modelId === m.id) || null;
    a.bot.g.position.set(spot.x, 0, spot.z); a.bot.g.rotation.y = spot.yaw; spot.occ = a;
    a.bot.g.scale.setScalar(.01); a.pop = 0;
    const el = document.createElement('div'); el.className = 'lab'; el.style.setProperty('--c', color);
    el.innerHTML = '<div class="bub" hidden></div><div class="tag"><i></i><span></span></div>';
    this.labelsEl.appendChild(el); a.el = el; a.bub = el.firstChild; a.tagT = el.querySelector('.tag span'); a.lastTag = ''; a.lastBub = '';
    this.agents.set(m.id, a);
    return a;
  }
  #removeAgent(a) {
    if (a.spot && a.spot.occ === a) a.spot.occ = null;
    if (a.target && a.target.res === a) a.target.res = null;
    this.scene.remove(a.bot.g); a.el.remove(); this.agents.delete(a.id);
  }
  #staff(key) { const id = this.seatOf[key]; return id ? this.agents.get(id) : null; }
  #say(a, t, s = 3.2) { a.say = t; a.sayUntil = this.simT + s; }
  #goTo(a, spot, status) { if (spot.res && spot.res !== a) return; spot.res = a; a.queue.push({ go: spot, status }); }
  #busy(a) { return a.path.length || a.queue.length || a.wait > 0; }

  #route(from, to) {
    const V = ([x, z]) => new THREE.Vector3(x, 0, z), p = [];
    if (from && from.room === to.room && from.room !== 'meet') p.push([to.x, to.z]);
    else {
      if (from) {
        p.push(...from.approach.slice().reverse());
        const d = R[from.room].door;
        if (R[from.room].cab) p.push([d[0], from.z < 0 ? -1.2 : 1.2]);
        p.push(R[from.room].cab ? [d[0], 0] : d);
      }
      const d2 = R[to.room].door;
      if (R[to.room].cab) { p.push([d2[0], 0]); p.push([d2[0], to.z < 0 ? -1.2 : 1.2]); } else p.push(d2);
      p.push(...to.approach, [to.x, to.z]);
    }
    return p.map(V);
  }
  #turn(a, yaw, dt, k = 10) { const r = a.bot.g.rotation; r.y += wrap(yaw - r.y) * Math.min(1, dt * k); }
  #step(a, dt) {
    const b = a.bot, p = b.g.position, T = this.simT;
    if (a.pop < 1) { a.pop = Math.min(1, a.pop + dt * 2.5); b.g.scale.setScalar(1.25 * (1 - Math.pow(1 - a.pop, 3))); }
    if (a.say && T > a.sayUntil) a.say = '';
    if (a.path.length) {
      const t = a.path[0], dx = t.x - p.x, dz = t.z - p.z, d = Math.hypot(dx, dz), sp = 4.3 * dt;
      if (d <= sp) { p.x = t.x; p.z = t.z; a.path.shift(); if (!a.path.length) { a.spot = a.target; a.spot.occ = a; if (a.spot.res === a) a.spot.res = null; } }
      else { p.x += dx / d * sp; p.z += dz / d * sp; this.#turn(a, Math.atan2(dx, dz), dt); }
      a.ph = (a.ph || 0) + dt * 11;
    } else if (a.wait > 0) a.wait -= dt;
    else if (a.queue.length) {
      const q = a.queue.shift();
      if (q.go) {
        if (a.spot === q.go) { if (q.go.res === a) q.go.res = null; return; }
        if (a.spot && a.spot.occ === a) a.spot.occ = null;
        a.target = q.go; q.go.res = a; a.path = this.#route(a.spot, q.go); a.spot = null; a.status = q.status || 'walking';
      } else if (q.wait) a.wait = q.wait;
      else if (q.fn) q.fn(a);
    }
    const walking = a.path.length > 0, sit = !walking && a.spot && a.spot.sit;
    const work = a.role && this.working[a.role];
    const typing = sit && (work || (a.role && a.spot === this.deskSpots[a.role] && T > a.breakUntil && a.live));
    if (!walking && a.spot) this.#turn(a, a.spot.yaw, dt, 6);
    if (walking) {
      const s = Math.sin(a.ph); b.legs[0].rotation.x = s * .65; b.legs[1].rotation.x = -s * .65; b.arms[0].rotation.x = -s * .55; b.arms[1].rotation.x = s * .55; b.body.position.y = Math.abs(Math.cos(a.ph)) * .07;
    } else if (sit) {
      b.legs.forEach(l => l.rotation.x = -1.45); b.body.position.y = -.1;
      const atDesk = a.spot === this.deskSpots[a.role];
      b.arms.forEach((m, i) => m.rotation.x = typing && atDesk ? -1.15 + Math.sin(T * 18 + i * 3) * .14 : -.25 + Math.sin(T * 1.5 + a.seed) * .05);
      b.head.rotation.x = typing && atDesk ? .12 : 0; b.head.rotation.z = typing ? 0 : Math.sin(T * .8 + a.seed) * .08;
    } else {
      b.legs.forEach(l => l.rotation.x = 0); b.body.position.y = Math.sin(T * 2 + a.seed) * .025; b.head.rotation.x = 0;
      b.arms.forEach((m, i) => m.rotation.x = Math.sin(T * 2 + a.seed + i) * .06);
    }
    const talking = a.say || a.live;
    b.head.position.y = 1.66 + (talking ? Math.abs(Math.sin(T * 9)) * .04 : 0);
    b.vm.emissiveIntensity = talking ? .9 + Math.sin(T * 14) * .4 : work === 'thinking' ? .5 + Math.sin(T * 4) * .4 : .8;
  }
  #statusOf(a) {
    if (a.path.length) return a.status;
    if (!a.spot) return '';
    if (a.role && this.working[a.role]) return this.working[a.role];
    if (a.spot.room === 'meet') return 'in meeting';
    if (a.role && a.spot === this.deskSpots[a.role]) return this.simT > a.breakUntil ? 'ready' : 'coffee break';
    if (!a.role) return 'available';
    return 'visiting';
  }

  #tick(dt) {
    this.simT += dt;
    const T = this.simT;
    for (let i = this.timers.length - 1; i >= 0; i--) if (this.timers[i].t <= T) { const f = this.timers[i].fn; this.timers.splice(i, 1); f(); }
    if (dt) {
      // Ambient life: lobby models mill about, staff take the odd break. No fake conversations.
      if (T > this.nextWander) {
        const free = this.lobbySpots.filter(s => !s.occ && !s.res), bots = [...this.agents.values()].filter(a => !a.role && !this.#busy(a) && a.spot?.room === 'lobby');
        if (free.length && bots.length) { const a = pick(bots); this.#goTo(a, pick(free), 'stretching legs'); }
        this.nextWander = T + 4 + Math.random() * 4;
      }
      if (!this.meetingOn && T > this.nextBreak) {
        const c = [...this.agents.values()].filter(a => a.role && !this.working[a.role] && !this.#busy(a) && a.spot === this.deskSpots[a.role]);
        if (c.length) pick(c).breakUntil = T + 6;
        this.nextBreak = T + 9 + Math.random() * 6;
      }
    }
    for (const a of this.agents.values()) this.#step(a, dt);
    for (const k of ROLE_KEYS) {
      const a = this.#staff(k), m = this.screens[k]; if (!m) continue;
      const on = a && a.spot === this.deskSpots[k] && !a.path.length;
      m.emissive.set(on ? a.color : '#333333');
      m.emissiveIntensity = on ? (this.working[k] ? .7 + Math.sin(T * 7 + k.length) * .2 + (Math.random() < .05 ? .2 : 0) : .35) : .15;
    }
    this.blinkers.forEach((m, i) => m.emissiveIntensity = Math.sin(T * 6 + i * 1.7) > 0 ? 1.2 : .2);
  }

  /* ===== labels & picking ===== */
  #labels() {
    this.roomLabs = {};
    for (const k in R) {
      if (k === 'hall') continue;
      const b = document.createElement('button'); b.className = 'rl'; b.dataset.room = k;
      b.innerHTML = `<span></span><small></small>`; b.onclick = () => this.onRoom(k);
      this.labelsEl.appendChild(b); this.roomLabs[k] = b;
    }
  }
  #roomSubs() {
    for (const k in this.roomLabs) {
      const el = this.roomLabs[k];
      el.firstChild.textContent = R[k].name || this.roomTitle(k);
      const id = this.seatOf[k], a = id && this.agents.get(id);
      el.lastChild.textContent = ROLE_KEYS.includes(k) ? (a ? a.label : 'empty desk') : k === 'meet' ? (this.meetingOn ? 'meeting now' : 'free') : [...this.agents.values()].filter(a => !a.role).length + ' waiting';
    }
  }
  #place(el, x, y, z, yOff = 0) {
    const v3 = this.v3 || (this.v3 = new THREE.Vector3());
    v3.set(x, y, z); const d = this.camera.position.distanceTo(v3); v3.project(this.camera);
    if (v3.z > 1 || Math.abs(v3.x) > 1.3 || Math.abs(v3.y) > 1.3) { el.style.display = 'none'; return d; }
    el.style.display = '';
    const s = Math.max(.6, Math.min(1.15, 34 / d));
    el.style.transform = `translate(${(v3.x + 1) / 2 * this.W}px,${(1 - v3.y) / 2 * this.H + yOff}px) translate(-50%,-100%) scale(${s})`;
    el.style.zIndex = String(1e4 - Math.round(d * 10));
    return d;
  }
  #placeLabels() {
    if (!this.lastSubs || performance.now() - this.lastSubs > 500) { this.#roomSubs(); this.lastSubs = performance.now(); }
    for (const k in this.roomLabs) { const [x, z] = R[k].lab, el = this.roomLabs[k]; this.#place(el, x, .1, z); el.style.transform += ' translate(50%,100%)'; }
    for (const a of this.agents.values()) {
      const p = a.bot.g.position; this.#place(a.el, p.x, 2.8 + a.bot.body.position.y * 1.25, p.z);
      const tg = a.role ? `${esc(this.roomTitle(a.role))} <em>· ${esc(a.label)}</em>` : `${esc(a.label)} <em>· lobby</em>`;
      if (tg !== a.lastTag) { a.tagT.innerHTML = tg; a.lastTag = tg; }
      const st = this.#statusOf(a); let cls = 'bub', html = '';
      const live = a.live ? a.live.replace(/\s+/g, ' ').slice(-110) : '';
      if (a.say) { cls += ' say'; html = esc(a.say); }
      else if (live) { cls += ' say'; html = (live.length >= 110 ? '…' : '') + esc(live); }
      else if (a.path.length) { cls += ' walk'; html = esc(st); }
      else if (st === 'thinking') html = 'thinking<span class="dots"><b>.</b><b>.</b><b>.</b></span>';
      else if (st === 'typing') html = 'typing<span class="dots"><b>.</b><b>.</b><b>.</b></span>';
      else if (st === 'coffee break') { cls += ' idle'; html = 'coffee break'; }
      else if (st === 'in meeting') { cls += ' idle'; html = 'in meeting'; }
      const key = cls + html;
      if (key !== a.lastBub) { a.bub.className = cls; a.bub.innerHTML = html; a.bub.hidden = !html; a.lastBub = key; }
    }
  }
  #roomAt(clientX, clientY) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mv = new THREE.Vector2((clientX - rect.left) / rect.width * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    const ray = this.ray || (this.ray = new THREE.Raycaster()); ray.setFromCamera(mv, this.camera);
    const h = ray.intersectObjects(this.pickables)[0];
    return h ? h.object.userData.room : null;
  }
  #picking() {
    const el = this.renderer.domElement; let down = null;
    el.addEventListener('pointerdown', e => down = [e.clientX, e.clientY]);
    el.addEventListener('pointerup', e => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
      const r = this.#roomAt(e.clientX, e.clientY); if (r && r !== 'hall') this.onRoom(r);
    });
    // Drag a model card from the side panel onto a cabin to seat it there.
    const over = e => {
      if (!e.dataTransfer.types.includes('text/x-model')) return;
      e.preventDefault(); const r = this.#roomAt(e.clientX, e.clientY);
      for (const k in this.roomLabs) this.roomLabs[k].classList.toggle('drop', k === r && ROLE_KEYS.includes(k));
    };
    const clear = () => { for (const k in this.roomLabs) this.roomLabs[k].classList.remove('drop'); };
    for (const t of [el, this.labelsEl]) {
      t.addEventListener('dragover', over);
      t.addEventListener('dragleave', clear);
      t.addEventListener('drop', e => {
        clear(); const id = e.dataTransfer.getData('text/x-model'); if (!id) return;
        e.preventDefault();
        const btn = e.target.closest?.('.rl');
        const r = btn ? btn.dataset.room : this.#roomAt(e.clientX, e.clientY);
        if (ROLE_KEYS.includes(r)) this.onDrop(r, id);
      });
    }
  }
  #home() {
    const a = this.W / this.H, tv = Math.tan(19 * Math.PI / 180), th = tv * a, port = a < .9;
    const d = Math.max((port ? 19 : 10.5) / tv, (port ? 13.5 : 24.5) / th) * 1.14;
    if (port) this.camera.position.set(1 + d * .66, d * .74, -d * .12); else this.camera.position.set(1 + d * .12, d * .74, d * .66);
    this.controls.target.set(1, 0, 0); this.controls.update();
  }
}
