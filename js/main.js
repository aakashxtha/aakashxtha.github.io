// Page wiring: renders content from data.js, drives the particle field from scroll position,
// and handles the case-study panel, the model viewer, and the motion control.

import { Field } from './field.js?v=30';
import { SHAPES, ENSEMBLE_SIZE } from './shapes.js?v=18';

const P = window.PROFILE;
const root = document.documentElement;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
// A link straight to a chapter (#lab, #contact…) is opened by the chapter code once the layout is
// ready. The anchor comes off the address at once, or the browser would jump to it again when the
// page finishes loading, measuring from before Selected work is pinned; it is put back once the
// page settles there.
const linked = ['#work', '#lab', '#path', '#contact'].includes(location.hash) ? location.hash : '';
if (linked) history.replaceState(null, '', location.pathname + location.search);
const narrow = () => matchMedia('(max-width: 860px)').matches;
root.classList.add(reduced ? 'js-still' : 'js-motion');
// "Pause motion" is remembered between visits; with it or reduced motion, nothing glides
let paused = false;
try { paused = localStorage.getItem('motion') === 'paused'; } catch {}
const still = () => reduced || paused;

/* ---------------- content ---------------- */

$('[data-tagline]').textContent = P.tagline;
$('[data-now]').textContent = P.now;
$('[data-base]').textContent = P.location;
$('[data-about]').textContent = P.about;
$('[data-personal]').textContent = P.personal;

$('[data-work]').innerHTML = P.projects.map((p, i) => `
  <li class="work-row" data-shape-key="${p.shape}">
    <button type="button" data-project="${p.id}">
      <span class="work-idx">${i + 1}</span>
      <span class="work-title">${esc(p.title)}</span>
      <span class="work-year">${esc(p.year)}</span>
      <span class="work-meta">
        <span>${esc(p.kicker)}</span>
        ${p.status === 'ongoing' ? '<span class="live">Ongoing</span>' : ''}
        <span class="work-read">Read the case</span>
      </span>
      <span class="work-hook"><span>${esc(p.hook)}</span></span>
    </button>
    ${p.repo ? `<a class="work-code" href="${p.repo}" target="_blank" rel="noreferrer">Code on GitHub</a>` : ''}
  </li>`).join('');

// one row per model, or per group of models (switched with tabs under the viewer)
const MODEL_ROWS = [];
P.models.forEach(m => {
  const key = m.group || m.id;
  let row = MODEL_ROWS.find(r => r.key === key);
  if (!row) MODEL_ROWS.push(row = { key, models: [] });
  row.models.push(m);
});
const rowOf = id => MODEL_ROWS.find(r => r.models.some(m => m.id === id));
$('[data-lab-list]').innerHTML = MODEL_ROWS.map((r, i) => {
  const g = P.modelGroups?.[r.key], first = r.models[0];
  const count = r.models.length > 1 ? `${r.models.length} models · ` : '';
  return `
  <li><button type="button" data-model="${first.id}" data-row="${r.key}" aria-pressed="false">
    <span class="lab-i">${i + 1}</span>
    <span class="lab-n">${esc(g ? g.name : first.name)}</span>
    <span class="lab-t">${count}${esc(g ? g.origin : first.origin)}</span>
  </button></li>`;
}).join('');

$('[data-path]').innerHTML = P.experience.map(x => `
  <li class="path-item">
    <span class="path-when">${esc(x.period)}</span>
    <div>
      <h3 class="path-role">${esc(x.role)}</h3>
      <p class="path-org">${esc(x.company)} <span>· ${esc(x.location)}</span></p>
      <ul class="path-bullets">${x.bullets.map(b => `<li>${esc(b)}</li>`).join('')}</ul>
    </div>
  </li>`).join('');

const E = P.education;
$('[data-edu]').innerHTML = `
  <h3>Education</h3>
  <p class="edu-school">${esc(E.school)}</p>
  <p class="edu-deg">${esc(E.degree)}, ${esc(E.date)}</p>
  <ul class="chips">${E.honors.map(h => `<li>${esc(h)}</li>`).join('')}</ul>`;
$('[data-talks]').innerHTML = `<h3>Talks and posters</h3>` + P.presentations.map(t => `
  <div class="talk"><p>${esc(t.title)}</p><span>${esc(t.venue)}, ${esc(t.where)}, ${esc(t.date)}</span></div>`).join('');

const GROUPS = { molecular_dynamics: 'Molecular dynamics', protein_design: 'Protein design', programming: 'Programming', wet_lab: 'Wet lab' };
$('[data-tools]').innerHTML = Object.entries(P.skills).map(([group, list]) =>
  `<dt>${esc(GROUPS[group] || group.replace(/_/g, ' '))}</dt><dd>${list.map(esc).join(', ')}</dd>`).join('');

const mail = $('[data-mail]');
mail.href = `mailto:${P.email}`;
mail.textContent = P.email;
$('[data-links]').innerHTML = [['GitHub', P.github], ['LinkedIn', P.linkedin]]
  .map(([l, h]) => `<li><a href="${h}" target="_blank" rel="noreferrer">${l}</a></li>`).join('');
$('[data-year]').textContent = new Date().getFullYear();
$('[data-updated]').textContent = `Updated ${P.updated}`;

/* ---------------- particle field ---------------- */

// Shapes are built in a worker so laying out the particles never stalls the page. The starting
// cloud is needed at once, so it is built here; if
// module workers aren't available, everything is built here as before.
const ON_PAGE = new Set(['cloud']);
let worker = null;
const pending = new Map();
try {
  worker = new Worker(new URL('./shape-worker.js?v=18', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const job = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error));
    else job.resolve(data.normals ? { data: data.data, normals: data.normals } : data.data);
  };
  worker.onerror = () => { worker = null; pending.forEach(job => job.retry()); pending.clear(); };
} catch { worker = null; }
let jobs = 0;
function buildShape(name, n) {
  if (!worker || ON_PAGE.has(name)) return SHAPES[name](n);
  return new Promise((resolve, reject) => {
    const id = jobs++;
    pending.set(id, { resolve, reject, retry: () => Promise.resolve(SHAPES[name](n)).then(resolve, reject) });
    worker.postMessage({ id, name, n });
  });
}

let field = null;
try {
  field = new Field($('.field'), { reduced });
  root.classList.add('has-gl');
} catch (err) {
  console.warn('Particle field unavailable:', err);
  root.classList.add('no-gl');
}

// where each shape sits on screen; desktop first, then narrow screens
const PLACE = {
  cloud:   [{ s: 0.85, opacity: 0, temp: 0.0006 }, { s: 0.9, opacity: 0, temp: 0.0006 }],   // Models: field rests
  fdh:     [{ x: 0.36, y: 0.04, s: 1.14 }, { x: 0, y: 0.3, s: 1.0 }],
  fdhwater: [{ x: 0.53, y: 0, s: 0.92 }, { x: 0, y: 0.1, s: 1.0, opacity: 0.25 }],
  work:    [{ x: 0.6, y: 0, s: 0.86 }, { x: 0.45, y: 0.1, s: 0.8, opacity: 0.22 }],
  case:    [{ x: -0.5, y: 0, s: 0.95 }, { x: 0, y: 0, s: 0.9, opacity: 0.2 }],
  sam:     [{ x: 0.58, y: 0.02, s: 0.95, lean: 0.55 }, { x: 0.45, y: 0.1, s: 0.85, opacity: 0.22, lean: 0.55 }],
  // tall enough to run past the top and bottom of the screen, centred in the open space left of
  // the text; its turning, rising, zoom and melting come from the scroll (see the Experience trigger)
  dna:     [{ x: -0.53, y: 0, s: 1.3, rate: 0.12, lean: 0.12 }, { x: 0.92, y: 0, s: 1.05, opacity: 0.16, rate: 0.55, lean: 0.12 }],
  // the closing Lorenz attractor above Get in touch (its flow is integrated in field.js), held
  // face on: field.js rocks it gently about that view
  lorenz:  [{ x: 0, y: 0.29, s: 0.56 }, { x: 0, y: 0.32, s: 0.8 }],
};
const WORK_ROOM = {
  sam: { x: 0.64, s: 0.74 }, nacl: { x: 0.64, s: 0.7 }, vp40: { x: 0.6, s: 0.72 },
  tem1: { x: 0.63, s: 0.76 }, cellulose: { x: 0.65, s: 0.6 },
};
const WORK_SHAPES = new Set(P.projects.map(p => p.shape));
// figures are numbered in the order a reader meets them: hero, About, each project, Experience
const FIG_ORDER = [...new Set(['fdh', 'fdhwater', ...P.projects.map(p => p.shape), 'dna'])];

let foldUntil = 0;   // during the opening fold the enzyme gathers on a firmer spring

// Some figures step through a set of real structures that share a frame: the VP40 target
// holds still while the macrocycle designs flow from pose to pose.
const CYCLES = {
  vp40: { size: ENSEMBLE_SIZE, every: 4200, label: k => `Design ${k + 1} of ${ENSEMBLE_SIZE}` },
};
const cycle = { timer: 0, k: 0 };

function stopCycle() {
  clearInterval(cycle.timer);
  cycle.timer = 0;
  $('[data-fig-extra]').textContent = '';
}

function startCycle(shape, place) {
  stopCycle();
  const c = CYCLES[shape], extra = $('[data-fig-extra]');
  cycle.k = 0;
  extra.textContent = c.label(0);
  if (reduced) return;
  cycle.timer = setInterval(() => {
    if (field.paused) return;
    cycle.k = (cycle.k + 1) % c.size;
    const name = `${shape}-${cycle.k}`;
    field.prepare(name, n => buildShape(name, n));
    field.to(name, { ...place, stiff: 0.011 });   // settle fast, then hold the pose
    extra.textContent = c.label(cycle.k);
  }, c.every);
}

function show(shape, slot = shape) {
  const fig = $('.fig');
  if (!field) return;
  field.prepare(shape, n => buildShape(shape, n));
  const soft = shape === 'fdh' && performance.now() < foldUntil ? { stiff: 0.011 } : {};
  const tilt = shape === 'sam' ? { lean: 0.55 } : {};
  // the widest figures are drawn a little smaller beside the list, to stay clear of it
  const room = slot === 'work' && !narrow() ? WORK_ROOM[shape] : {};
  const tone = shape === 'nylon' ? { opacity: 0.75, s: 0.68 } : {};
  const place = { ...(PLACE[slot] || PLACE.work)[narrow() ? 1 : 0], ...tilt, ...room, ...tone, ...soft };
  const moved = field.to(shape, place);
  if (CYCLES[shape]) startCycle(shape, place);
  else stopCycle();

  // the helix's scroll effects belong to the closing chapter only; they are applied again once
  // the move has registered, since that resets the placement they adjust
  if (shape === 'dna') { dnaScroll(); moved.then(dnaScroll); }
  else Object.assign(field, { drift: 0, zoom: 1, zip: 1, flow: 0 });

  const text = P.figures[shape];
  const num = `Fig. ${FIG_ORDER.indexOf(shape) + 1}`;
  if (!text) { fig.classList.add('off'); return; }
  fig.classList.remove('off');
  fig.classList.toggle('right', ((PLACE[slot] || PLACE.work)[0].x || 0) > 0.2);
  if ($('[data-fig-text]').textContent === text) return;
  fig.classList.add('swap');
  clearTimeout(show.t);
  show.t = setTimeout(() => {
    $('[data-fig-num]').textContent = num;
    $('[data-fig-text]').textContent = text;
    fig.classList.remove('swap');
  }, 280);
}

// The closing chapter (Experience, then Get in touch) is one scroll, and its figure is driven by
// it. At the top of Experience the helix's two strands stand apart; scrolling winds them together
// and pairs their bases, finishing the double helix a third of the way down, while it turns,
// rises through the frame and the camera closes in. Then, as Get in touch comes up the screen,
// the helix lets go of its particles into the Lorenz equations, and they fall onto the attractor.
// Scrolling back up runs all of it in reverse.
const ease = x => x * x * (3 - 2 * x);
function dnaScroll() {
  if (!field) return;
  const clamp = x => Math.min(1, Math.max(0, x));
  const box = $('#path').getBoundingClientRect();
  const p = clamp(-box.top / Math.max(1, box.height - innerHeight));
  const m = ease(clamp(1 - $('#contact').getBoundingClientRect().top / innerHeight));
  // without motion there is no release: the finished helix stays to the end
  if (field.current !== 'dna') return show('dna');
  const i = narrow() ? 1 : 0, A = PLACE.dna[i], B = PLACE.lorenz[i];
  if (still()) { Object.assign(field.goal, { opacity: 1 }, A); return; }
  const across = k => (A[k] ?? 0) + ((B[k] ?? 0) - (A[k] ?? 0)) * m;
  Object.assign(field.goal, {
    // it crosses to the centre late, once the end of Experience has scrolled out of its way
    x: (A.x ?? 0) + ((B.x ?? 0) - (A.x ?? 0)) * ease(clamp((m - 0.6) / 0.4)), y: across('y'), s: across('s'), lean: across('lean'), rate: across('rate'),
    // it holds still at both ends: at the top so the strands open side by side, and once
    // released so the attractor eases round to face the reader
    spin: p > 0.08 && m < 0.5,
    temp: (A.temp ?? 0.00003) + ((B.temp ?? 0.00003) - (A.temp ?? 0.00003)) * m,
    opacity: (A.opacity ?? 1) + ((B.opacity ?? 1) - (A.opacity ?? 1)) * m,
  });
  field.zip = 0.14 + 0.86 * ease(Math.min(1, p / 0.33));   // never quite straight: strands, not poles
  field.twist = (p * 3 + m) * Math.PI;                     // the last half turn squares the attractor up
  field.drift = (-0.16 + p * 0.32) * (1 - m);
  field.zoom = 1 + 0.8 * p * (1 - m);
  field.flow = m;
}

let activeSection = 'top';
let workShape = P.projects[0].shape;
let caseOpen = false;

function showSection(sec) {
  if (caseOpen) return;
  const shape = sec.dataset.shape;
  if (sec.id === 'work') show(workShape, 'work');
  else show(shape);
}

/* ---------------- start ---------------- */

// No loading screen: the page is readable at once, and the particles fold into the enzyme
// as soon as its coordinates arrive. The name waits for the fonts so it doesn't reflow.
async function boot() {
  if (field) {
    field.prepare('cloud', n => buildShape('cloud', n));
    field.start();
  }
  const fonts = Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 600))]);
  const mol = field ? field.prepare('fdh', n => buildShape('fdh', n)) : Promise.resolve();
  // the fold starts the moment the enzyme's coordinates arrive, not after the fonts: a firm
  // spring gathers the cloud into it in about a second
  mol.catch(() => {}).then(() => {
    foldUntil = performance.now() + 1000;
    if (activeSection === 'top') show('fdh');
    setTimeout(() => { if (activeSection === 'top') showSection($('#top')); }, 1100);
  });
  await fonts;
  document.body.classList.remove('is-loading');
  initScroll();
  await mol.catch(() => {});
  // warm the remaining targets in the background
  const rest = ['fdhwater', ...WORK_SHAPES, 'dna'];
  const idle = window.requestIdleCallback || (f => setTimeout(f, 200));
  rest.forEach((s, i) => setTimeout(() => idle(() => field?.prepare(s, n => buildShape(s, n))), 600 + i * 250));
}

/* ---------------- scroll ---------------- */

let lenis = null;
let workPin = null;
// keep section heads clear of the fixed nav when jumping (it gains a row of links on phones)
const navClear = () => $('.nav').offsetHeight + 24;

function initScroll() {
  const { gsap, ScrollTrigger } = window;
  gsap.registerPlugin(ScrollTrigger);

  if (!reduced && window.Lenis) {
    // a little under the default wheel speed: the page reads as calm, and each chapter is easy to stop in
    lenis = new window.Lenis({ lerp: paused ? 1 : 0.1, wheelMultiplier: 0.8 });
    lenis.on('scroll', () => ScrollTrigger.update());
    gsap.ticker.add(t => lenis.raf(t * 1000));
    gsap.ticker.lagSmoothing(0);
  }

  $$('[data-link]').forEach(a => a.addEventListener('click', e => {
    const id = a.getAttribute('href');
    if (!id?.startsWith('#')) return;
    e.preventDefault();
    if (goToChapter(id)) return;
    if (lenis) lenis.scrollTo(id === '#top' ? 0 : id, { duration: 1.4, immediate: paused, offset: id === '#top' ? 0 : -navClear() });
    else if (id === '#top') scrollTo({ top: 0 });
    else $(id).scrollIntoView();
  }));

  // Selected work is pinned while you scroll through it, and the list is tied to the scroll:
  // between two projects it sits part-way between their centred positions, so it moves with the
  // trackpad rather than jumping once the project changes. The project nearest the centre is the
  // active one, and the field rebuilds into it. Created before the section triggers so their
  // positions account for the pin.
  const work = $('#work'), inner = $('.work-inner'), rows = $$('.work-row');
  let step = -1, progress = 0, workInView = false;
  const centre = i => {
    const row = rows[i], box = row.getBoundingClientRect(), top = inner.getBoundingClientRect().top;
    const y = box.top - top + box.height / 2 - innerHeight * 0.55;
    return -Math.max(0, Math.min(y, inner.scrollHeight - innerHeight * 0.9));
  };
  const placeList = () => {
    const f = progress * rows.length, i = Math.min(rows.length - 1, Math.floor(f));
    const a = centre(i), b = i < rows.length - 1 ? centre(i + 1) : a;
    gsap.set(inner, { y: a + (b - a) * Math.min(1, f - i) });
  };
  workPin = ScrollTrigger.create({
    trigger: work, start: 'top top', end: () => `+=${rows.length * innerHeight * 0.22}`,
    pin: true, anticipatePin: 1,
    onUpdate: self => {
      progress = self.progress;
      const i = Math.min(rows.length - 1, Math.round(progress * rows.length));
      if (i === step) return;
      step = i;
      // while pinned this section owns the field, whatever the section triggers think
      activeSection = 'work';
      $$('.nav-links a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#work'));
      setWork(rows[i]);
      if (!caseOpen) show(workShape, 'work');
    },
  });
  // placed every frame while the section is on screen: the rows' one-line summaries open and
  // close with a transition, and the list has to follow their heights as they change
  new IntersectionObserver(([en]) => { workInView = en.isIntersecting; }).observe(work);
  gsap.ticker.add(() => { if (workInView) placeList(); });

  // section → particle shape
  $$('main > section').forEach(sec => {
    ScrollTrigger.create({
      trigger: sec, start: 'top 55%', end: 'bottom 55%',
      onToggle: self => {
        if (!self.isActive) return;
        activeSection = sec.id || activeSection;
        if (sec.id === 'top' && performance.now() < foldUntil) return;
        showSection(sec);
        $$('.nav-links a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === `#${sec.id}`));
      },
    });
  });

  addEventListener('scroll', () => {
    if (activeSection === 'path' || activeSection === 'contact') dnaScroll();
  }, { passive: true });

  initChapters();
  initLab();
}

/* ---------------- chapters ---------------- */

// Above Selected work the page scrolls as usual. From there on it still follows the wheel or
// finger one to one, but when you let go it settles on a stop: one for each project in Selected
// work, then Models, then the closing chapter: Experience running on into Get in touch, which
// scrolls freely all the way down and only settles at its top. The settle starts from where the smooth
// scroll was already heading, so the motion carries straight into the stop rather than halting
// and starting again, and a small push in one direction is enough to reach the next stop.
const CHAPTERS = ['#work', '#lab', '#path', '#contact'];
// origin: where the current gesture began; auto: until when the page is moving itself (a nav
// link, a key, a settle), which is not a gesture to settle after
const chap = { dir: 1, lastWheel: 0, lastScroll: 0, touching: false, origin: 0, auto: 0 };

// every place the page can rest, top to bottom: { id, start, end } in scroll pixels, where
// end > start marks a stretch that scrolls freely. Measured fresh: it only runs when the page
// settles or a key is pressed, never on every wheel event.
function stops() {
  const max = ScrollTrigger.maxScroll(window);
  const band = (workPin.end - workPin.start) / P.projects.length;
  // +1 keeps each project's stop safely inside its own band of the pin
  const list = P.projects.map((_, i) => {
    const y = workPin.start + (i ? i * band + 1 : 0);
    return { id: '#work', start: y, end: y };
  });
  const lab = Math.min($('#lab').getBoundingClientRect().top + scrollY, max);
  list.push({ id: '#lab', start: lab, end: Math.max(lab, Math.min(lab + $('#lab').offsetHeight - innerHeight, max)) });
  // Experience and Get in touch are one chapter, free from its top to the end of the page
  const path = Math.min($('#path').getBoundingClientRect().top + scrollY, max);
  list.push({ id: '#path', start: path, end: max });
  return list;
}

// where a nav link or a shared link should land; Get in touch is the end of the last chapter
function chapterY(id) {
  if (id === '#contact') return Math.min($('#contact').getBoundingClientRect().top + scrollY, ScrollTrigger.maxScroll(window));
  return stops().find(s => s.id === id).start;
}

const heading = () => (lenis ? lenis.targetScroll : scrollY);

function scrollToY(y, smooth = {}) {
  chap.origin = y;
  chap.auto = performance.now() + (smooth.duration ?? 1.2) * 1000 + 300;
  if (lenis) lenis.scrollTo(y, still() ? { immediate: true } : smooth);
  else scrollTo({ top: y });
}

function goToChapter(id) {
  if (!CHAPTERS.includes(id) || !workPin) return false;
  scrollToY(chapterY(id), { duration: 1.1 });
  return true;
}

// Where to come to rest after scrolling toward y, moving in direction dir from origin (where the
// gesture began); null means stay put. Between two stops, moving a fifth of the way (at most
// 100px) is enough to carry on to the next.
function restFor(y, dir, origin) {
  const list = stops(), first = list[0].start;
  if (y < first - innerHeight * 0.5) return null;        // the opening scrolls freely
  // Selected work mostly in view: settle into it when heading down, or when only just out of it
  if (y < first - 1) return dir > 0 || y > first - innerHeight * 0.25 ? first : null;
  const s = list.find(s => y >= s.start - 1 && y <= s.end + 1);
  if (s) {
    // a swipe that enters Experience from outside lands on its edge rather than coasting past
    // its heading; once inside, it scrolls freely
    if (s.end > s.start && origin < s.start - 1) return s.start;
    if (s.end > s.start && origin > s.end + 1) return s.end;
    return null;
  }
  const below = list.findIndex(s => s.start > y);
  if (below < 0) return list[list.length - 1].end;
  const a = list[below - 1].end, b = list[below].start, push = Math.min((b - a) * 0.2, 100);
  return (dir > 0 ? y - a > push : b - y < push) ? b : a;
}

// One stop at a time for the keyboard; null leaves the key to the browser.
function nextStop(dir) {
  const list = stops(), y = heading(), first = list[0].start;
  if (y < first - 1) return dir > 0 && y + innerHeight * 0.5 >= first ? first : null;
  const inside = list.find(s => y > s.start + 1 && y < s.end - 1);
  if (inside) return null;                                // let the keys scroll Experience
  if (dir > 0) return list.find(s => s.start > y + 1)?.start ?? null;
  return [...list].reverse().find(s => s.end < y - 1)?.end ?? Math.max(0, first - innerHeight);
}

function initChapters() {
  // Settling waits until input stops (the end of a trackpad's coast, a pause on the wheel), then
  // retargets the smooth scroll that is still running. With reduced or paused motion there is no
  // glide to carry into, so the page simply stays where it was left.
  let timer = 0;
  const settle = () => {
    if (caseOpen || chap.touching || still() || !workPin) return;
    const y = heading(), to = restFor(y, chap.dir, chap.origin);
    if (to !== null && Math.abs(to - y) > 1) scrollToY(to, { lerp: 0.1 });
  };
  const queue = ms => { clearTimeout(timer); timer = setTimeout(settle, ms); };

  addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey || !e.deltaY) return;   // ⌘/Ctrl + wheel zooms the viewer
    const now = performance.now();
    if (now - chap.lastWheel > 250) chap.origin = heading();   // a new gesture starts here
    chap.dir = Math.sign(e.deltaY);
    chap.lastWheel = now;
    queue(130);
  }, { capture: true, passive: true });

  // touch and scrollbar drags scroll natively; settle once the page has stopped moving
  let lastY = scrollY, hashTimer = 0;
  addEventListener('scroll', () => {
    const y = scrollY, now = performance.now();
    if (y !== lastY && now - chap.lastWheel > 400 && now > chap.auto) {
      if (now - chap.lastScroll > 250) chap.origin = lastY;   // a drag or swipe starts here
      chap.dir = Math.sign(y - lastY);
      queue(160);
    }
    chap.lastScroll = now;
    lastY = y;
    clearTimeout(hashTimer);
    hashTimer = setTimeout(() => {
      // the address shows the chapter on screen, so it can be shared or reloaded
      const list = stops(), at = scrollY >= list[0].start - 2 && [...list].reverse().find(s => scrollY >= s.start - 2);
      const contact = $('#contact').getBoundingClientRect().top < innerHeight * 0.5;
      const hash = at ? (at.id === '#path' && contact ? '#contact' : at.id) : '';
      if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname + location.search);
    }, 300);
  }, { passive: true });
  addEventListener('touchstart', () => { chap.touching = true; chap.origin = scrollY; }, { passive: true });
  addEventListener('touchend', () => { chap.touching = false; queue(160); }, { passive: true });

  addEventListener('keydown', e => {
    if (caseOpen || e.altKey || e.ctrlKey || e.metaKey) return;
    const tag = e.target.tagName;
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    const space = e.key === ' ' && !/^(BUTTON|A)$/.test(tag);   // space presses a focused button
    const dir = e.key === 'ArrowDown' || e.key === 'PageDown' || (space && !e.shiftKey) ? 1
      : e.key === 'ArrowUp' || e.key === 'PageUp' || (space && e.shiftKey) ? -1 : 0;
    if (!dir) return;
    const to = nextStop(dir);
    if (to === null) return;
    e.preventDefault();
    chap.dir = dir;
    scrollToY(to, { duration: 0.8 });
  });

  // a link straight to a chapter (#lab, #contact…) opens on that chapter
  // (after load, once the browser's own jump to the anchor and the pin's layout have both settled)
  if (linked) {
    const id = linked;
    history.scrollRestoration = 'manual';
    // The pin's extra length can arrive after the first jump, and late fonts can move things
    // again, so check the landing for a moment and correct it, unless the reader has moved.
    const land = tries => {
      if (chap.lastWheel || chap.touching) return;
      const y = chapterY(id);
      if (Math.abs(scrollY - y) > 1) {
        chap.origin = y;
        chap.auto = performance.now() + 500;
        // Lenis measures the page lazily; its height from before the pin was added would cap the jump
        lenis?.resize();
        lenis ? lenis.scrollTo(y, { immediate: true, force: true }) : scrollTo({ top: y });
      }
      if (tries) setTimeout(land, 120, tries - 1);
    };
    const open = () => setTimeout(() => { ScrollTrigger.refresh(); land(10); }, 50);
    document.readyState === 'complete' ? open() : addEventListener('load', open, { once: true });
  }
}

/* ---------------- work ---------------- */

function setWork(row) {
  $$('.work-row').forEach(r => r.classList.toggle('on', r === row));
  workShape = row.dataset.shapeKey;
  if (activeSection === 'work' && !caseOpen) show(workShape, 'work');
}

// scrolling picks the project (see the pinned trigger); keyboard focus does too, for keyboard users
$$('.work-row').forEach(row => {
  const btn = $('button', row);
  btn.addEventListener('focus', () => setWork(row));
  btn.addEventListener('click', () => openCase(btn.dataset.project, btn));
});
$('.work-row')?.classList.add('on');

/* ---------------- case study ---------------- */

const caseEl = $('.case');
let caseReturn = null;

function openCase(id, from) {
  const p = P.projects.find(x => x.id === id);
  if (!p) return;
  caseReturn = from;
  const links = [
    p.repo && `<a class="btn" href="${p.repo}" target="_blank" rel="noreferrer">Code on GitHub</a>`,
    p.relatedPdb && `<a class="btn" href="https://www.rcsb.org/structure/${p.relatedPdb}" target="_blank" rel="noreferrer">PDB entry ${p.relatedPdb}</a>`,
    p.relatedModels?.length && `<button class="btn" type="button" data-to-model="${p.relatedModels[0]}">View the model</button>`,
  ].filter(Boolean).join('');
  $('[data-case]').innerHTML = `
    <p class="case-kicker">${esc(p.kicker)}</p>
    <h2 class="case-title" id="case-title">${esc(p.title)}</h2>
    <p class="case-aff">${esc(p.affiliation)}</p>
    <p class="case-summary">${esc(p.summary)}</p>
    <p class="case-facts">${p.metrics.map(m => `<span>${esc(m.label)} <b>${esc(m.value)}</b></span>`).join('')}</p>
    <h3>What I did</h3>
    <ol class="case-hl">${p.highlights.map(h => `<li>${esc(h)}</li>`).join('')}</ol>
    ${p.presentation ? `<h3>Presented</h3><div class="case-pres"><p>${esc(p.presentation.title)}</p><span>${esc(p.presentation.venue)}, ${esc(p.presentation.where)}</span></div>` : ''}
    <h3>Tools</h3>
    <ul class="chips">${p.tags.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
    ${links ? `<div class="case-links">${links}</div>` : ''}`;
  $('.case-panel').scrollTop = 0;
  caseEl.classList.add('open');
  root.classList.add('case-open');
  // modal: the page behind can't be reached with Tab or a screen reader while the panel is open
  caseEl.inert = false;
  caseEl.setAttribute('aria-hidden', 'false');
  $('main').inert = $('.nav').inert = true;
  caseOpen = true;
  lenis?.stop();
  show(p.shape, 'case');
  setTimeout(() => $('.case-close').focus({ preventScroll: true }), 50);
}

function closeCase() {
  if (!caseOpen) return;
  caseEl.classList.remove('open');
  root.classList.remove('case-open');
  // hand focus back before hiding the panel, so focus never sits inside hidden content
  $('main').inert = $('.nav').inert = false;
  caseReturn?.focus({ preventScroll: true });
  caseEl.inert = true;
  caseEl.setAttribute('aria-hidden', 'true');
  caseOpen = false;
  lenis?.start();
  showSection($(`#${activeSection}`) || $('#work'));
}

$$('[data-close]').forEach(b => b.addEventListener('click', closeCase));
addEventListener('keydown', e => { if (e.key === 'Escape') closeCase(); });
caseEl.addEventListener('click', e => {
  const b = e.target.closest('[data-to-model]');
  if (!b) return;
  closeCase();
  selectModel(b.dataset.toModel);
  goToChapter('#lab');
});

/* ---------------- model viewer ---------------- */

const lab = { viewer: null, model: null, style: null, spin: true, loading: null };
const labStatus = $('[data-lab-status]');
// The wheel scrolls the page, even over the viewer; only ⌘/Ctrl + wheel (and trackpad pinch,
// which browsers report as ctrl + wheel) reaches 3Dmol to zoom. Caught on the way down, before
// the canvas sees it, and handed to the page scroller instead.
$('[data-lab-viewer]').addEventListener('wheel', e => {
  if (e.ctrlKey || e.metaKey) return;
  e.stopPropagation();
  if (!lenis) return;                        // native scrolling carries on by itself
  e.preventDefault();
  const step = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? innerHeight : 1;
  lenis.scrollTo(lenis.targetScroll + e.deltaY * step);
}, { capture: true, passive: false });

function loadScript(src) {
  return new Promise((ok, fail) => {
    const s = document.createElement('script');
    s.src = src; s.onload = ok; s.onerror = fail;
    document.head.append(s);
  });
}

function initLab() {
  const io = new IntersectionObserver(async ([en]) => {
    if (!en.isIntersecting) return;
    io.disconnect();
    labStatus.textContent = 'Starting the viewer…';
    try {
      await loadScript('https://cdn.jsdelivr.net/npm/3dmol@2.4.2/build/3Dmol-min.js');
      lab.viewer = window.$3Dmol.createViewer($('[data-lab-viewer]'), { backgroundColor: '#0b0a09', antialias: true });
      // open on a protein: the design work is what the viewer should lead with
      selectModel(lab.pending || (P.models.find(m => m.type === 'protein') || P.models[0]).id);
    } catch {
      labStatus.textContent = 'The viewer failed to load. Check your connection.';
    }
  }, { rootMargin: '600px 0px' });
  io.observe($('#lab'));
  // a spinning viewer re-renders every frame; stop it whenever it is off screen
  new IntersectionObserver(([en]) => {
    lab.onScreen = en.isIntersecting;
    lab.viewer?.spin(lab.onScreen && lab.spin ? 'y' : false, 0.5);
  }).observe($('.lab-stage'));
}

const ELEMENT_COLORS = { prop: 'elem', map: { C: '#ece6d9', O: '#e0a060', N: '#8fa3ad', S: '#e8c890', P: '#e0a060', H: '#5f5a52' } };

function paintModel() {
  const v = lab.viewer, m = lab.model;
  if (!v || !m) return;
  const style = lab.style;
  let spec;
  if (style === 'cartoon' && m.type === 'surface') {
    spec = { stick: { colorscheme: ELEMENT_COLORS, radius: 0.14 } };   // no backbone to draw
  } else if (style === 'cartoon') {
    const G = window.$3Dmol.Gradient;
    const color = G?.CustomLinear
      ? { colorscheme: { prop: 'resi', gradient: new G.CustomLinear(0, 300, ['#8fa3ad', '#ece6d9', '#e0a060']) } }
      : { color: '#ece6d9' };
    spec = { cartoon: { ...color, opacity: 0.95 } };
  } else if (style === 'sphere') spec = { sphere: { colorscheme: ELEMENT_COLORS, scale: 0.9 } };
  else if (style === 'line') spec = { line: { colorscheme: ELEMENT_COLORS } };
  else spec = { stick: { colorscheme: ELEMENT_COLORS, radius: 0.14 } };
  v.setStyle({}, spec);
  // on the monolayers the gold stays a solid slab whatever style the ligands are in
  if (m.type === 'surface') v.setStyle({ resn: ['IAU', 'AUL'] }, { sphere: { color: '#c8935a', scale: 0.95 } });
  v.render();
  // only proteins and nucleic acids have a backbone to draw as a cartoon
  $('[data-style] [data-v="cartoon"]').hidden = !['protein', 'nucleic'].includes(m.type);
  $$('[data-style] button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === style)));
}

async function selectModel(id) {
  const m = P.models.find(x => x.id === id);
  if (!m) return;
  const row = rowOf(id);
  $$('[data-row]').forEach(b => {
    const on = b.dataset.row === row.key;
    b.setAttribute('aria-pressed', String(on));
    if (on) b.dataset.model = id;            // reopening the row returns to this version
  });
  const g = P.modelGroups?.[row.key];
  $('[data-lab-name]').textContent = g ? g.name : m.name;
  $('[data-lab-desc]').textContent = m.desc;
  $('.lab-stage').classList.toggle('has-variants', row.models.length > 1);
  // rebuild the version buttons only when the group changes, so keyboard focus stays put
  const variants = $('[data-variants]');
  if (variants.dataset.row !== row.key) {
    variants.dataset.row = row.key;
    variants.innerHTML = row.models.length > 1 ? row.models.map(x =>
      `<button type="button" data-variant="${x.id}">${esc(x.variant || x.name)}</button>`).join('') : '';
  }
  $$('[data-variant]', variants).forEach(b => b.setAttribute('aria-pressed', String(b.dataset.variant === id)));
  if (!lab.viewer) { lab.pending = id; return; }
  const token = lab.loading = id;
  labStatus.textContent = `Loading ${m.name}…`;
  try {
    const text = await (await fetch(m.file)).text();
    if (lab.loading !== token) return;
    const v = lab.viewer;
    v.clear();
    v.addModel(text, 'pdb');
    lab.model = m;
    lab.style = m.defaultStyle || (m.type === 'protein' ? 'cartoon' : 'stick');
    paintModel();
    // start every model from the same orientation; otherwise the last model's spin carries over
    v.spin(false);
    const view = v.getView();
    view.splice(4, 4, 0, 0, 0, 1);
    v.setView(view);
    v.zoomTo();
    // monolayers: side view, gold at the bottom and the thiols standing up, held still
    if (m.type === 'surface') v.rotate(-70, 'x');
    v.zoom(m.type === 'surface' ? 1.9 : 1.15);
    lab.spin = m.type !== 'surface' && !still();   // the Spin button can still turn it on
    $('[data-spin]').setAttribute('aria-pressed', String(lab.spin));
    v.spin(lab.spin && lab.onScreen !== false ? 'y' : false, 0.5);
    v.render();
    labStatus.textContent = m.origin;
  } catch {
    labStatus.textContent = `Couldn't load ${m.name}.`;
  }
}

$('[data-lab-list]').addEventListener('click', e => {
  const b = e.target.closest('[data-model]');
  if (b) selectModel(b.dataset.model);
});
$('[data-variants]').addEventListener('click', e => {
  const b = e.target.closest('[data-variant]');
  if (b) selectModel(b.dataset.variant);
});
// arrows step through the models in a group, wrapping around at either end
$$('.lab-arrow').forEach(b => b.addEventListener('click', () => {
  const id = lab.loading || lab.model?.id;
  const row = id && rowOf(id);
  if (!row || row.models.length < 2) return;
  const i = row.models.findIndex(m => m.id === id), n = row.models.length;
  selectModel(row.models[(i + Number(b.dataset.step) + n) % n].id);
}));
$('[data-style]').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !lab.model) return;
  lab.style = b.dataset.v;
  paintModel();
});
$('[data-spin]').addEventListener('click', e => {
  lab.spin = !lab.spin;
  e.currentTarget.setAttribute('aria-pressed', String(lab.spin));
  lab.viewer?.spin(lab.spin ? 'y' : false, 0.5);
});
addEventListener('resize', () => lab.viewer?.resize());

/* ---------------- pause ---------------- */

// Pausing stops everything that moves on its own: the particles, the viewer's spin, and the
// smooth-scroll glide.
const pauseBtn = $('[data-pause]');
function setPaused(on) {
  paused = on;
  pauseBtn.setAttribute('aria-pressed', String(on));
  pauseBtn.textContent = on ? 'Resume motion' : 'Pause motion';
  if (field) field.paused = on;
  if (field?.current === 'dna') dnaScroll();   // the closing figure differs with and without motion
  if (lenis) lenis.options.lerp = on ? 1 : 0.1;
  if (on && lab.spin) {
    lab.spin = false;
    $('[data-spin]').setAttribute('aria-pressed', 'false');
    lab.viewer?.spin(false);
  }
}
pauseBtn.addEventListener('click', () => {
  setPaused(!paused);
  try { localStorage.setItem('motion', paused ? 'paused' : 'on'); } catch {}
});
if (paused) setPaused(true);

boot();
