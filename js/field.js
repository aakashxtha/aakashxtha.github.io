// Particle field — one GPU-simulated point cloud that morphs between molecular targets.
// Positions and velocities live in float textures (GPUComputationRenderer); every particle
// is pulled toward its slot in the current target, stirred by curl noise ("temperature"),
// and pushed away from the pointer.

import * as THREE from 'three';
import { GPUComputationRenderer } from 'three/addons/misc/GPUComputationRenderer.js';
import { SHAPES } from './shapes.js?v=18';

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

// The DNA figure (shapes.js) can be shown part-built: uZip = 1 is the double helix as built; below
// that its two strands unwind about the axis and part, each carrying its half of every base pair,
// until at 0 they stand side by side as separate chains. The constants are the helix's own.
const DNA = /* glsl */`
uniform float uZip;
const float DNA_H = 2.4, DNA_R = 0.2, DNA_WIND = 6.2831853 * 46.0 / 10.5, DNA_GROOVE = 2.4;
// the winding to undo at height y: the whole turn at that height, less the part already made
float dnaUnwind(float y){ return (0.5 - y / DNA_H) * DNA_WIND * (uZip - 1.0); }
vec2 turnXZ(vec2 v, float d){ float c = cos(d), s = sin(d); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
vec3 dnaPart(vec3 q){
  float a = (0.5 - q.y / DNA_H) * DNA_WIND;
  vec2 A = DNA_R * vec2(cos(a), sin(a)), B = DNA_R * vec2(cos(a + DNA_GROOVE), sin(a + DNA_GROOVE));
  float side = distance(q.xz, A) < distance(q.xz, B) ? 1.0 : -1.0;
  vec2 xz = turnXZ(q.xz, dnaUnwind(q.y));
  // unwound, the strands lie at angles 0 and DNA_GROOVE at every height; part them along that line
  vec2 apart = normalize(vec2(1.0, 0.0) - vec2(cos(DNA_GROOVE), sin(DNA_GROOVE)));
  xz += apart * side * (1.0 - uZip) * 0.26;
  return vec3(xz.x, q.y, xz.y);
}
`;

// The closing figure: the Lorenz attractor. As uFlow rises the particles are released from their
// figure into the Lorenz equations, integrated here every frame, and fall onto its two wings,
// streaming round them without ever retracing a path. Object space maps onto Lorenz space with z up
// (centred on 25) and turned an eighth about it, which puts both wings face on to the reader.
const LORENZ = /* glsl */`
uniform float uFlow;
const float L_SCALE = 25.0, L_STEP = 0.0045;
vec3 lorenzStep(vec3 p){
  vec3 L = vec3((p.x - p.z) * 0.70711, (p.x + p.z) * 0.70711, p.y) * L_SCALE + vec3(0.0, 0.0, 25.0);
  vec3 f = vec3(10.0 * (L.y - L.x), L.x * (28.0 - L.z) - L.y, L.x * L.y - 8.0 / 3.0 * L.z);
  vec3 s = vec3((f.x + f.y) * 0.70711, f.z, (f.y - f.x) * 0.70711) * (L_STEP / L_SCALE);
  float l = length(s);
  return l > 0.09 ? s * (0.09 / l) : s;     // a particle knocked far off comes back, not away
}
`;

const VELOCITY = /* glsl */`
uniform sampler2D uTarget;
uniform float uTime, uStiff, uDamp, uTemp, uAspect, uWaterTemp;
uniform vec2 uMouse;
uniform float uMouseOn;
uniform mat4 uModel, uModelInv, uViewProj;
${NOISE}
${DNA}
${LORENZ}
void main(){
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec3 p = texture2D(texturePosition, uv).xyz;
  vec3 v = texture2D(textureVelocity, uv).xyz;
  vec4 target = texture2D(uTarget, uv);
  vec3 t = uZip < 0.999 ? dnaPart(target.xyz) : target.xyz;
  float r = hash(uv);
  // kind 3 is solvent: a loose spring to its slot and its own flowing noise, so water keeps
  // moving around a structure that holds still
  float water = step(2.5, target.w);

  v += (t - p) * uStiff * (0.45 + 1.1 * r) * mix(1.0, 0.25, water);
  v += curl(p * 1.3 + vec3(0.0, 0.0, uTime * 0.07)) * uTemp * (0.6 + 0.8 * r);
  // only solvent gets the second noise field; skipping it elsewhere halves the noise work
  if (water > 0.5) v += curl(p * 2.2 + vec3(0.0, uTime * 0.3, 0.0)) * uWaterTemp;

  // released into the attractor: the flow takes over from the spring as uFlow rises (dividing by
  // the damping so that, fully released, each frame moves a particle exactly one Lorenz step)
  if (uFlow > 0.001) v = mix(v, lorenzStep(p) / uDamp, uFlow);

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
uniform float uFlow;
void main(){
  vec2 uv = gl_FragCoord.xy / resolution.xy;
  vec4 p = texture2D(texturePosition, uv);
  vec3 v = texture2D(textureVelocity, uv).xyz;
  float tk = texture2D(uTarget, uv).w;
  // on the attractor: bone where a particle is slow, warming through slate to amber in the fastest
  // whips through the centre; the slow blend below leaves a short glowing trail
  if (uFlow > 0.5) tk = 2.0 * smoothstep(0.022, 0.036, length(v));
  float kind = (tk > 2.5 || p.w > 2.5) ? tk : mix(p.w, tk, 0.04);
  gl_FragColor = vec4(p.xyz + v, kind);
}`;

const RENDER_VS = /* glsl */`
attribute vec2 ref;
uniform sampler2D tPos, tNrm;
uniform mat4 uModel;
uniform float uSize, uPixel, uFlow;
varying float vKind, vDepth, vSeed, vHasN;
varying vec3 vN;
${DNA}
void main(){
  vec4 p = texture2D(tPos, ref);
  vec4 mv = viewMatrix * uModel * vec4(p.xyz, 1.0);
  gl_Position = projectionMatrix * mv;
  vKind = p.w;
  vDepth = smoothstep(6.2, 3.0, -mv.z);       // 1 at the near side, 0 at the far side
  vSeed = fract(sin(dot(ref, vec2(91.7, 13.3))) * 9134.2);
  // surface normal of the shape this particle belongs to (ribbons), if the shape has one
  vec4 nr = texture2D(tNrm, ref);
  vHasN = nr.w * step(uFlow, 0.5);              // released particles no longer lie on a surface
  // a part-built helix: turn each strand's surface normal with the strand
  vec3 n = nr.xyz;
  if (uZip < 0.999) n.xz = turnXZ(n.xz, dnaUnwind(p.y));
  vN = normalize(mat3(uModel) * n + 1e-6);
  float water = step(2.5, vKind);
  float accent = clamp(vKind - 1.0, 0.0, 1.0) * (1.0 - water);
  float jitter = mix(0.8 + 0.35 * vSeed, 1.0, vHasN);     // surfaces use one even dot size
  gl_PointSize = uSize * uPixel * (jitter + 0.25 * accent) * mix(1.0, 0.7, water) * mix(1.0, 0.45, uFlow) / -mv.z;
  // on the attractor the paths take over (TRACE); only a few particles stay lit, as sparks on them
  if (vSeed < smoothstep(0.25, 1.0, uFlow) * 0.94) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

// The attractor's paths, drawn as fine glowing lines. Each line starts at a particle and follows
// the same equations a little way ahead, so the lines slide along themselves as the particles
// move. They add light where they cross: bone where the flow is slow, amber where it is fast.
const TRACES = 3200, TRACE_STEPS = 80;
const TRACE_VS = /* glsl */`
attribute vec2 ref;
attribute float along;
uniform sampler2D tPos;
uniform mat4 uModel;
varying float vAlong, vSpeed, vNear;
${LORENZ}
void main(){
  vec3 p = texture2D(tPos, ref).xyz, s = lorenzStep(p);
  for (int i = 0; i < ${TRACE_STEPS}; i++) {
    if (float(i) >= along) break;
    p += s;
    s = lorenzStep(p);
  }
  vec4 mv = viewMatrix * uModel * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  vAlong = along / ${TRACE_STEPS}.0;
  vSpeed = length(s);
  vNear = smoothstep(5.2, 3.4, -mv.z);
}`;
const TRACE_FS = /* glsl */`
uniform vec3 uBone, uAmber;
uniform float uFlow, uOpacity, uGlow;
varying float vAlong, vSpeed, vNear;
void main(){
  float fade = vAlong * vAlong * smoothstep(1.0, 0.94, vAlong);      // a long tail and a bright head
  vec3 col = mix(uBone, uAmber, smoothstep(0.012, 0.03, vSpeed));
  gl_FragColor = vec4(col * fade * mix(0.35, 1.0, vNear) * uGlow * uOpacity * smoothstep(0.35, 1.0, uFlow), 0.0);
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

// The shaders light and write colours as they appear on screen, so take each hex as it is: three
// would otherwise convert it to linear light, which turned the amber brick red.
const ink = hex => new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace);

export class Field {
  #paused;

  constructor(canvas, { reduced = false } = {}) {
    const small = innerWidth < 860 || (innerHeight < 500 && matchMedia('(pointer: coarse)').matches) || navigator.hardwareConcurrency <= 4;
    this.size = small ? 128 : 384;              // 16k particles on phones, 147k on desktops
    this.count = this.size * this.size;
    this.reduced = reduced;
    this.#paused = false;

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
    // scroll-driven extras the page can set: an extra turn about the vertical axis (radians), a
    // vertical drift (in the same units as placement y), a zoom on top of the placement scale,
    // and zip, how far the DNA figure is built (1 = the finished helix; see DNA above). None of
    // them apply when motion is paused or reduced.
    this.twist = 0;
    this.twistNow = 0;
    this.drift = 0;
    this.zoom = 1;
    this.zip = 1;
    this.owed = 1;           // simulation steps due (see frame)
    this.flow = 0;           // how far released into the Lorenz attractor (see LORENZ)
    this.place = { x: 0, y: 0, s: 1 };       // current placement (lerped)
    this.goal = { x: 0, y: 0, s: 1, temp: 0.00003, opacity: 1, spin: true, rate: 0.08, lean: 0.35 };
    this.mouse = new THREE.Vector2(9, 9);
    this.tiltNow = { x: 0, y: 0 };             // the pointer's tilt, eased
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
      uMouse: { value: this.mouse }, uMouseOn: { value: this.reduced ? 0 : 1 }, uZip: { value: 1 },
      uFlow: { value: 0 }, uWaterTemp: { value: this.reduced ? 0.00001 : 0.00006 },
      uModel: { value: this.model }, uModelInv: { value: this.modelInv }, uViewProj: { value: this.viewProj },
    });
    posVar.material.uniforms.uTarget = { value: startTex };
    posVar.material.uniforms.uFlow = { value: 0 };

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
        uBone: { value: ink('#ece6d9') }, uAmber: { value: ink('#ff9f43') },
        uSlate: { value: ink('#8fa3ad') }, uOpacity: { value: 1 }, uZip: { value: 1 },
        uFlow: { value: 0 },
      },
    });
    const pts = new THREE.Points(geo, this.material);
    pts.frustumCulled = false;
    this.scene.add(pts);
    this.#initTraces();
  }

  #initTraces() {
    const verts = TRACE_STEPS + 1, lines = Math.min(TRACES, this.count >> 3);
    const ref = new Float32Array(lines * verts * 2), along = new Float32Array(lines * verts);
    const index = new Uint32Array(lines * TRACE_STEPS * 2);
    for (let l = 0, q = 0; l < lines; l++) {
      const i = Math.floor(l * this.count / lines);      // particles spread evenly through the field
      for (let v = 0; v < verts; v++) {
        const at = l * verts + v;
        ref[at * 2] = (i % this.size + 0.5) / this.size;
        ref[at * 2 + 1] = (Math.floor(i / this.size) + 0.5) / this.size;
        along[at] = v;
        if (v) { index[q++] = at - 1; index[q++] = at; }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lines * verts * 3), 3));
    geo.setAttribute('ref', new THREE.BufferAttribute(ref, 2));
    geo.setAttribute('along', new THREE.BufferAttribute(along, 1));
    geo.setIndex(new THREE.BufferAttribute(index, 1));
    const { tPos, uModel, uBone, uAmber, uFlow, uOpacity } = this.material.uniforms;
    this.traces = new THREE.LineSegments(geo, new THREE.ShaderMaterial({
      vertexShader: TRACE_VS, fragmentShader: TRACE_FS,
      transparent: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      uniforms: { tPos, uModel, uBone, uAmber, uFlow, uOpacity, uGlow: { value: 0.42 } },
    }));
    this.traces.frustumCulled = false;
    this.traces.visible = false;
    this.scene.add(this.traces);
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
    // without motion the particles don't travel: the new shape appears in place and fades in
    // (the same shape moving to another slot just jumps there, without the fade)
    if (this.#still && this.shown !== name) this.#snap(pos);
    this.shown = name;
  }

  get paused() { return this.#paused; }
  set paused(on) {
    this.#paused = on;
    // pausing mid-morph would freeze a half-built shape; finish it at once instead
    if (on && this.current) this.targets[this.current]?.then(({ pos }) => { if (this.#paused) this.#snap(pos); });
  }

  get #still() { return this.#paused || this.reduced; }

  // Put every particle on its slot in `pos` with no velocity, then fade the cloud back in.
  #snap(pos) {
    for (const rt of this.posVar.renderTargets) this.gpu.renderTexture(pos, rt);
    for (const rt of this.velVar.renderTargets) this.gpu.renderTexture(this.noNormals, rt);
    this.material.uniforms.tPos.value = this.gpu.getCurrentRenderTarget(this.posVar).texture;
    this.material.uniforms.uOpacity.value = 0;
  }

  start() {
    const loop = () => { this.raf = requestAnimationFrame(loop); this.frame(); };
    loop();
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const k = 1 - Math.pow(0.04, dt);           // frame-rate independent easing
    const kp = this.#still ? 1 : k;              // without motion, placement jumps instead of gliding
    const g = this.goal, pl = this.place;
    const u = this.material.uniforms;
    // fully faded out (behind the model viewer): clear once, then skip simulating and drawing
    if (g.opacity === 0 && u.uOpacity.value < 0.01) {
      if (!this.asleep) { this.renderer.clear(); this.asleep = true; }
      return;
    }
    this.asleep = false;
    const drift = this.#still ? 0 : this.drift, zoom = this.#still ? 1 : this.zoom;
    pl.x += (g.x - pl.x) * kp; pl.y += (g.y + drift - pl.y) * kp; pl.s += (g.s * zoom - pl.s) * kp;
    u.uOpacity.value += (g.opacity - u.uOpacity.value) * k;

    // place the object: half-extents of the view at the origin plane
    const halfH = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.position.z;
    const halfW = halfH * this.camera.aspect;
    const fit = Math.min(halfH, halfW * 0.9) * 0.82;
    // spinning shapes drift around y; flat ones (text) ease back to face the camera
    if (g.spin === false) {
      this.spin += (Math.round(this.spin / (Math.PI * 2)) * Math.PI * 2 - this.spin) * kp;
      this.lean += (0 - this.lean) * kp;
    } else {
      this.rate += (g.rate - this.rate) * k;
      if (!this.#still) this.spin += dt * this.rate;
      this.lean += (g.lean - this.lean) * kp;
    }
    // the pointer tilts the figure a little
    const sway = this.#still ? 0 : g.spin === false ? 0.3 : 1;
    this.tiltNow.x += (this.tilt.x - this.tiltNow.x) * k;
    this.tiltNow.y += (this.tilt.y - this.tiltNow.y) * k;
    if (!this.#still) this.twistNow += (this.twist - this.twistNow) * k;
    // the attractor rocks slowly about its best view instead of turning edge on
    const flow = this.#still ? 0 : this.flow, now = this.velVar.material.uniforms.uTime.value;
    const rockY = flow * 0.5 * Math.sin(now * 0.25), rockX = flow * 0.14 * Math.sin(now * 0.17);
    this.rot.set(this.lean + rockX + this.tiltNow.x * sway, this.spin + this.twistNow + rockY + this.tiltNow.y * sway, 0);

    this.model.compose(
      new THREE.Vector3(pl.x * halfW, pl.y * halfH, 0),
      new THREE.Quaternion().setFromEuler(this.rot),
      new THREE.Vector3().setScalar(fit * pl.s),
    );
    this.modelInv.copy(this.model).invert();
    this.camera.updateMatrixWorld();
    this.viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);

    this.velVar.material.uniforms.uZip.value = u.uZip.value = this.#still ? 1 : this.zip;
    this.traces.visible = flow > 0.35;
    this.velVar.material.uniforms.uFlow.value = this.posVar.material.uniforms.uFlow.value = u.uFlow.value = flow;
    // paused: the particles hold where they are; only placement and opacity settle
    if (!this.#paused) {
      const vu = this.velVar.material.uniforms;
      vu.uTime.value += dt;
      // the simulation is tuned for 60 steps a second; keep to that on faster and slower screens
      if (Math.abs(dt * 60 - 1) < 0.3) this.owed = 1;
      else this.owed = Math.min(2, this.owed + dt * 60);
      vu.uTemp.value = this.reduced ? Math.min(g.temp, 0.00003) : g.temp;
      for (; this.owed >= 1; this.owed--) this.gpu.compute();
      u.tPos.value = this.gpu.getCurrentRenderTarget(this.posVar).texture;
    }
    this.renderer.render(this.scene, this.camera);
  }
}
