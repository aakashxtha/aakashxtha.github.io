// Particle field — one GPU-simulated point cloud that morphs between molecular targets.
// Positions and velocities live in float textures (GPUComputationRenderer); every particle
// is pulled toward its slot in the current target, stirred by curl noise ("temperature"),
// and pushed away from the pointer.

import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { SHAPES } from './shapes.js?v=16';

const NOISE = /* glsl */`
vec4 permute(vec4 x){ return mod(((x*34.0)+1.0)*x, 289.0); }
vec4 taylorInvSqrt(vec4 r){ return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + 2.0 * C.xxx;
  vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;
  i = mod(i, 289.0);
  vec4 p = permute(permute(permute(
            i.z + vec4(0.0, i1.z, i2.z, 1.0))
          + i.y + vec4(0.0, i1.y, i2.y, 1.0))
          + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0/7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0)*2.0 + 1.0;
  vec4 s1 = floor(b1)*2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw*sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw*sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
vec3 curl(vec3 p){
  const float e = 0.1;
  vec3 dx = vec3(e, 0.0, 0.0), dy = vec3(0.0, e, 0.0), dz = vec3(0.0, 0.0, e);
  float n1 = snoise(p + dy + vec3(31.4)), n2 = snoise(p - dy + vec3(31.4));
  float n3 = snoise(p + dz + vec3(-17.1)), n4 = snoise(p - dz + vec3(-17.1));
  float n5 = snoise(p + dz), n6 = snoise(p - dz);
  float n7 = snoise(p + dx + vec3(-17.1)), n8 = snoise(p - dx + vec3(-17.1));
  float n9 = snoise(p + dx + vec3(31.4)), n10 = snoise(p - dx + vec3(31.4));
  float n11 = snoise(p + dy), n12 = snoise(p - dy);
  return vec3((n1 - n2) - (n3 - n4), (n5 - n6) - (n7 - n8), (n9 - n10) - (n11 - n12)) / (2.0 * e);
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
`;

const VELOCITY = /* glsl */`
uniform sampler2D uTarget;
uniform float uTime, uStiff, uDamp, uTemp, uAspect, uWaterTemp;
uniform vec2 uMouse;
uniform float uMouseOn;
uniform mat4 uModel, uModelInv, uViewProj;
${NOISE}
void main(){
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec3 p = texture2D(texturePosition, uv).xyz;
  vec3 v = texture2D(textureVelocity, uv).xyz;
  vec4 target = texture2D(uTarget, uv);
  vec3 t = target.xyz;
  float r = hash(uv);
  // kind 3 is solvent: a loose spring to its slot and its own flowing noise, so water keeps
  // moving around a structure that holds still
  float water = step(2.5, target.w);

  v += (t - p) * uStiff * (0.45 + 1.1 * r) * mix(1.0, 0.25, water);
  v += curl(p * 1.3 + vec3(0.0, 0.0, uTime * 0.07)) * uTemp * (0.6 + 0.8 * r);
  v += curl(p * 2.2 + vec3(0.0, uTime * 0.3, 0.0)) * uWaterTemp * water;

  // pointer: work in screen space, push back in object space
  vec4 clip = uViewProj * uModel * vec4(p, 1.0);
  vec2 d = clip.xy / clip.w - uMouse;
  d.x *= uAspect;
  float len = length(d);
  vec3 dir = normalize(mat3(uModelInv) * vec3(d.x, d.y, 0.25 * (r - 0.5)) + 1e-5);
  v += dir * uMouseOn * 0.0009 * smoothstep(0.22, 0.0, len);

  gl_FragColor = vec4(v * uDamp, 1.0);
}`;

const POSITION = /* glsl */`
uniform sampler2D uTarget;
void main(){
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec4 p = texture2D(texturePosition, uv);
  vec3 v = texture2D(textureVelocity, uv).xyz;
  float tk = texture2D(uTarget, uv).w;
  float kind = (tk > 2.5 || p.w > 2.5) ? tk : mix(p.w, tk, 0.04);
  gl_FragColor = vec4(p.xyz + v, kind);
}`;

const RENDER_VS = /* glsl */`
attribute vec2 ref;
uniform sampler2D tPos, tNrm;
uniform mat4 uModel;
uniform float uSize, uPixel;
varying float vKind, vDepth, vSeed, vHasN;
varying vec3 vN;
void main(){
  vec4 p = texture2D(tPos, ref);
  vec4 mv = viewMatrix * uModel * vec4(p.xyz, 1.0);
  gl_Position = projectionMatrix * mv;
  vKind = p.w;
  vDepth = smoothstep(6.2, 3.0, -mv.z);       // 1 at the near side, 0 at the far side
  vSeed = fract(sin(dot(ref, vec2(91.7, 13.3))) * 9134.2);
  // surface normal of the shape this particle belongs to (ribbons), if the shape has one
  vec4 nr = texture2D(tNrm, ref);
  vHasN = nr.w;
  vN = normalize(mat3(uModel) * nr.xyz + 1e-6);
  float water = step(2.5, vKind);
  float accent = clamp(vKind - 1.0, 0.0, 1.0) * (1.0 - water);
  float jitter = mix(0.8 + 0.35 * vSeed, 1.0, vHasN);     // surfaces use one even dot size
  gl_PointSize = uSize * uPixel * (jitter + 0.25 * accent) * mix(1.0, 0.7, water) / -mv.z;
}`;

const RENDER_FS = /* glsl */`
uniform vec3 uBone, uAmber, uSlate;
uniform float uOpacity;
varying float vKind, vDepth, vSeed, vHasN;
varying vec3 vN;
// Opaque, depth-tested dots, so near parts hide far parts and the far side falls into shadow.
// Particles on a surface (cartoon ribbons) are lit with that surface's normal, so ribbons
// brighten and darken as they twist; everything else is lit as a tiny sphere.
void main(){
  vec2 c = (gl_PointCoord - 0.5) * 2.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  vec3 n = vec3(c.x, -c.y, sqrt(1.0 - r2));
  if (vHasN > 0.5) n = vN.z < 0.0 ? -vN : vN;       // two-sided ribbon
  vec3 L = normalize(vec3(-0.45, 0.55, 0.7));
  float diffuse = max(dot(n, L), 0.0);
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), mix(24.0, 36.0, vHasN));
  float water = step(2.5, vKind);
  float accent = clamp(vKind - 1.0, 0.0, 1.0) * (1.0 - water);
  vec3 base = mix(uBone, uSlate, clamp(vKind, 0.0, 1.0));
  base = mix(base, uAmber, accent);
  base = mix(base, uSlate * 0.9, water);
  vec3 col = base * (0.24 + 0.85 * diffuse) + spec * mix(0.25, 0.4, vHasN) * (1.0 - water);
  col *= mix(0.32, 1.0, vDepth) * uOpacity;
  gl_FragColor = vec4(col, 1.0);
}`;

export class Field {
  constructor(canvas, { reduced = false } = {}) {
    const small = Math.min(innerWidth, innerHeight) < 700 || navigator.hardwareConcurrency <= 4;
    this.size = small ? 128 : 384;              // 16k particles on phones, 147k on desktops
    this.count = this.size * this.size;
    this.reduced = reduced;
    this.paused = false;

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(innerWidth, innerHeight, false);
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, innerWidth / innerHeight, 0.1, 50);
    this.camera.position.set(0, 0, 4.2);

    this.targets = {};
    this.rot = new THREE.Euler(0.35, 0, 0);
    this.spin = 0;
    this.lean = 0.35;
    this.rate = 0.08;
    this.tilt = { x: 0, y: 0 };
    this.place = { x: 0, y: 0, s: 1 };       // current placement (lerped)
    this.goal = { x: 0, y: 0, s: 1, temp: 0.00003, opacity: 1, spin: true, rate: 0.08, lean: 0.35 };
    this.mouse = new THREE.Vector2(9, 9);
    this.model = new THREE.Matrix4();
    this.modelInv = new THREE.Matrix4();
    this.viewProj = new THREE.Matrix4();
    this.clock = new THREE.Clock();

    this.#initSim();
    this.#initPoints();
    addEventListener('resize', () => this.#resize());
    addEventListener('pointermove', e => {
      this.mouse.set(e.clientX / innerWidth * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
      this.tilt.x = this.mouse.y * 0.12;
      this.tilt.y = this.mouse.x * 0.18;
    });
    document.addEventListener('pointerleave', () => this.mouse.set(9, 9));
  }

  #initSim() {
    const gpu = new GPUComputationRenderer(this.size, this.size, this.renderer);
    if (!this.renderer.capabilities.isWebGL2 && !this.renderer.extensions.has('OES_texture_float')) {
      gpu.setDataType(THREE.HalfFloatType);
    }
    const pos0 = gpu.createTexture(), vel0 = gpu.createTexture();
    const start = SHAPES.cloud(this.count);
    pos0.image.data.set(start);
    const posVar = gpu.addVariable('texturePosition', POSITION, pos0);
    const velVar = gpu.addVariable('textureVelocity', VELOCITY, vel0);
    gpu.setVariableDependencies(posVar, [posVar, velVar]);
    gpu.setVariableDependencies(velVar, [posVar, velVar]);

    const startTex = this.#dataTexture(start);
    Object.assign(velVar.material.uniforms, {
      uTarget: { value: startTex }, uTime: { value: 0 }, uStiff: { value: 0.007 }, uDamp: { value: 0.84 },
      uTemp: { value: 0.00003 }, uAspect: { value: innerWidth / innerHeight },
      uMouse: { value: this.mouse }, uMouseOn: { value: 1 }, uWaterTemp: { value: this.reduced ? 0.00001 : 0.00006 },
      uModel: { value: this.model }, uModelInv: { value: this.modelInv }, uViewProj: { value: this.viewProj },
    });
    posVar.material.uniforms.uTarget = { value: startTex };

    const err = gpu.init();
    if (err) throw new Error(err);
    Object.assign(this, { gpu, posVar, velVar });
  }

  #initPoints() {
    this.noNormals = this.#dataTexture(new Float32Array(this.count * 4));
    const ref = new Float32Array(this.count * 2);
    for (let i = 0; i < this.count; i++) {
      ref[i * 2] = (i % this.size + 0.5) / this.size;
      ref[i * 2 + 1] = (Math.floor(i / this.size) + 0.5) / this.size;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.count * 3), 3));
    geo.setAttribute('ref', new THREE.BufferAttribute(ref, 2));
    this.material = new THREE.ShaderMaterial({
      vertexShader: RENDER_VS, fragmentShader: RENDER_FS,
      transparent: false, depthWrite: true, depthTest: true, blending: THREE.NormalBlending,
      uniforms: {
        tPos: { value: null }, tNrm: { value: this.noNormals }, uModel: { value: this.model },
        uSize: { value: this.size === 128 ? 16 : 7 }, uPixel: { value: this.renderer.getPixelRatio() },
        uBone: { value: new THREE.Color('#efe9dc') }, uAmber: { value: new THREE.Color('#ff9f43') },
        uSlate: { value: new THREE.Color('#8fa3ad') }, uOpacity: { value: 1 },
      },
    });
    const pts = new THREE.Points(geo, this.material);
    pts.frustumCulled = false;
    this.scene.add(pts);
  }

  #dataTexture(arr) {
    const tex = new THREE.DataTexture(arr, this.size, this.size, THREE.RGBAFormat, THREE.FloatType);
    tex.needsUpdate = true;
    return tex;
  }

  #resize() {
    this.camera.aspect = innerWidth / innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.velVar.material.uniforms.uAspect.value = innerWidth / innerHeight;
  }

  // Register a target. `make` is a sync or async function of particle count returning either
  // Float32Array(count*4) of x, y, z, kind, or { data, normals } where normals holds a surface
  // normal per particle (w = 1 where it applies) for lighting.
  async prepare(name, make) {
    this.targets[name] ??= Promise.resolve(make(this.count)).then(r => {
      const { data, normals } = r instanceof Float32Array ? { data: r } : r;
      return { pos: this.#dataTexture(data), nrm: normals ? this.#dataTexture(normals) : this.noNormals };
    });
    return this.targets[name];
  }

  // Morph toward a registered target. Placement is in screen-ish units: x/y in [-1, 1] of the
  // visible half-extent, s = scale relative to fitting the viewport height.
  // spin = false faces the camera; otherwise `rate` is the turn speed (rad/s) and `lean` the x tilt.
  async to(name, { x = 0, y = 0, s = 1, temp = 0.00003, opacity = 1, stiff = 0.007, spin = true, rate = 0.08, lean = 0.35 } = {}) {
    this.current = name;
    const { pos, nrm } = await this.targets[name];
    if (this.current !== name) return;
    this.velVar.material.uniforms.uTarget.value = pos;
    this.posVar.material.uniforms.uTarget.value = pos;
    this.material.uniforms.tNrm.value = nrm;
    this.velVar.material.uniforms.uStiff.value = stiff;
    Object.assign(this.goal, { x, y, s, temp, opacity, spin, rate, lean });
  }


  start() {
    const loop = () => { this.raf = requestAnimationFrame(loop); this.frame(); };
    loop();
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    if (this.paused) { this.renderer.render(this.scene, this.camera); return; }
    const k = 1 - Math.pow(0.04, dt);           // frame-rate independent easing
    const g = this.goal, pl = this.place;
    const u = this.material.uniforms;
    // fully faded out (behind the model viewer): clear once, then skip simulating and drawing
    if (g.opacity === 0 && u.uOpacity.value < 0.01) {
      if (!this.asleep) { this.renderer.clear(); this.asleep = true; }
      return;
    }
    this.asleep = false;
    pl.x += (g.x - pl.x) * k; pl.y += (g.y - pl.y) * k; pl.s += (g.s - pl.s) * k;
    u.uOpacity.value += (g.opacity - u.uOpacity.value) * k;

    // place the object: half-extents of the view at the origin plane
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.position.z;
    const halfW = halfH * this.camera.aspect;
    const fit = Math.min(halfH, halfW * 0.9) * 0.82;
    // spinning shapes drift around y; flat ones (text) ease back to face the camera
    if (g.spin === false) {
      this.spin += (Math.round(this.spin / (Math.PI * 2)) * Math.PI * 2 - this.spin) * k;
      this.lean += (0 - this.lean) * k;
    } else {
      this.rate += (g.rate - this.rate) * k;
      if (!this.reduced) this.spin += dt * this.rate;
      this.lean += (g.lean - this.lean) * k;
    }
    const sway = g.spin === false ? 0.3 : 1;
    this.rot.set(this.lean + this.tilt.x * sway, this.spin + this.tilt.y * sway, 0);
    this.model.compose(
      new THREE.Vector3(pl.x * halfW, pl.y * halfH, 0),
      new THREE.Quaternion().setFromEuler(this.rot),
      new THREE.Vector3().setScalar(fit * pl.s),
    );
    this.modelInv.copy(this.model).invert();
    this.camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);

    const vu = this.velVar.material.uniforms;
    vu.uTime.value += dt;
    vu.uTemp.value = this.reduced ? Math.min(g.temp, 0.00003) : g.temp;

    this.gpu.compute();
    u.tPos.value = this.gpu.getCurrentRenderTarget(this.posVar).texture;
    this.renderer.render(this.scene, this.camera);
  }
}
