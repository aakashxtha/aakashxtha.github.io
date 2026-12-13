// Page wiring: renders content from data.js, drives the particle field from scroll position,
// and handles the case-study panel, the model viewer, and the motion control.

import { Field } from './field.js?v=15';
import { SHAPES, ENSEMBLE_SIZE } from './shapes.js?v=16';

const P = window.PROFILE;
const root = document.documentElement;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = () => matchMedia('(max-width: 860px)').matches;
root.classList.add(reduced ? 'js-still' : 'js-motion');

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
  worker = new Worker(new URL('./shape-worker.js?v=16', import.meta.url), { type: 'module' });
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
  fdhwater: [{ x: 0.5, y: 0, s: 0.95 }, { x: 0, y: 0.1, s: 1.0, opacity: 0.25 }],
  work:    [{ x: 0.6, y: 0, s: 0.86 }, { x: 0.45, y: 0.1, s: 0.8, opacity: 0.22 }],
  case:    [{ x: -0.5, y: 0, s: 0.95 }, { x: 0, y: 0, s: 0.9, opacity: 0.2 }],
  sam:     [{ x: 0.58, y: 0.02, s: 0.95, lean: 0.55 }, { x: 0.45, y: 0.1, s: 0.85, opacity: 0.22, lean: 0.55 }],
  dna:     [{ x: -0.6, y: 0, s: 1.0, rate: 0.55, lean: 0.12 }, { x: 0.92, y: 0, s: 1.05, opacity: 0.16, rate: 0.55, lean: 0.12 }],
  gyroid:  [{ x: 0, y: 0.34, s: 0.42, rate: 0.16, lean: 0.45 }, { x: 0, y: 0.32, s: 0.85, rate: 0.16, lean: 0.45 }],
};
const WORK_SHAPES = new Set(P.projects.map(p => p.shape));
// figures are numbered in the order a reader meets them: hero, About, each project, Experience
const FIG_ORDER = [...new Set(['fdh', 'fdhwater', ...P.projects.map(p => p.shape), 'dna'])];

let foldUntil = 0;   // during the opening fold the enzyme gathers on a softer spring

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
  const soft = shape === 'fdh' && performance.now() < foldUntil ? { stiff: 0.003 } : {};
  const tilt = shape === 'sam' ? { lean: 0.55 } : {};
  const tone = shape === 'nylon' ? { opacity: 0.75, s: 0.68 } : {};
  const place = { ...(PLACE[slot] || PLACE.work)[narrow() ? 1 : 0], ...tilt, ...tone, ...soft };
  field.to(shape, place);
  if (CYCLES[shape]) startCycle(shape, place);
  else stopCycle();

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
  const fonts = Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 1500))]);
  const mol = field ? field.prepare('fdh', n => buildShape('fdh', n)) : Promise.resolve();
  await fonts;
  document.body.classList.remove('is-loading');
  initScroll();
  await mol.catch(() => {});
  // the fold: a softer spring so the cloud collapses into the enzyme over a few seconds
  foldUntil = performance.now() + 3000;
  if (activeSection === 'top') show('fdh');
  setTimeout(() => { if (activeSection === 'top') showSection($('#top')); }, 3100);
  // warm the remaining targets in the background
  const rest = ['fdhwater', ...WORK_SHAPES, 'dna', 'gyroid'];
  const idle = window.requestIdleCallback || (f => setTimeout(f, 200));
  rest.forEach((s, i) => setTimeout(() => idle(() => field?.prepare(s, n => buildShape(s, n))), 600 + i * 250));
}

/* ---------------- scroll ---------------- */

let lenis = null;
const NAV_CLEAR = 80;   // keep section heads clear of the fixed nav when jumping

function initScroll() {
  const { gsap, ScrollTrigger } = window;
  gsap.registerPlugin(ScrollTrigger);

  if (!reduced && window.Lenis) {
    lenis = new window.Lenis({ lerp: 0.1 });
    lenis.on('scroll', () => ScrollTrigger.update());
    gsap.ticker.add(t => lenis.raf(t * 1000));
    gsap.ticker.lagSmoothing(0);
  }

  $$('[data-link]').forEach(a => a.addEventListener('click', e => {
    const id = a.getAttribute('href');
    if (!id?.startsWith('#')) return;
    e.preventDefault();
    if (lenis) lenis.scrollTo(id === '#top' ? 0 : id, { duration: 1.4, offset: id === '#top' ? 0 : -NAV_CLEAR });
    else if (id === '#top') scrollTo({ top: 0 });
    else $(id).scrollIntoView();
  }));

  // Selected work is pinned while you scroll through it: each project holds for a stretch of
  // scrolling, then the list glides up to centre the next one and the field rebuilds into it.
  // Created before the section triggers so their positions account for the pin.
  const work = $('#work'), inner = $('.work-inner'), rows = $$('.work-row');
  let step = -1;
  const centre = i => {
    const row = rows[i], box = row.getBoundingClientRect(), top = inner.getBoundingClientRect().top;
    const y = box.top - top + box.height / 2 - innerHeight * 0.55;
    return -Math.max(0, Math.min(y, inner.scrollHeight - innerHeight * 0.9));
  };
  ScrollTrigger.create({
    trigger: work, start: 'top top', end: () => `+=${rows.length * innerHeight * 0.35}`,
    pin: true, anticipatePin: 1,
    onUpdate: self => {
      const i = Math.min(rows.length - 1, Math.floor(self.progress * rows.length));
      if (i === step) return;
      step = i;
      // while pinned this section owns the field, whatever the section triggers think
      activeSection = 'work';
      $$('.nav-links a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#work'));
      setWork(rows[i]);
      if (!caseOpen) show(workShape, 'work');
      gsap.to(inner, { y: centre(i), duration: reduced ? 0 : 0.8, ease: 'power3.inOut', overwrite: true });
    },
    onLeaveBack: () => { step = -1; gsap.to(inner, { y: 0, duration: 0.5, overwrite: true }); },
  });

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


  initLab();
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
    <dl class="case-metrics">${p.metrics.map(m => `<div><dt>${esc(m.label)}</dt><dd>${esc(m.value)}</dd></div>`).join('')}</dl>
    <h3>What I did</h3>
    <ol class="case-hl">${p.highlights.map(h => `<li>${esc(h)}</li>`).join('')}</ol>
    ${p.presentation ? `<h3>Presented</h3><div class="case-pres"><p>${esc(p.presentation.title)}</p><span>${esc(p.presentation.venue)}, ${esc(p.presentation.where)}</span></div>` : ''}
    <h3>Tools</h3>
    <ul class="chips">${p.tags.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
    ${links ? `<div class="case-links">${links}</div>` : ''}`;
  $('.case-panel').scrollTop = 0;
  caseEl.classList.add('open');
  root.classList.add('case-open');
  caseEl.setAttribute('aria-hidden', 'false');
  caseOpen = true;
  lenis?.stop();
  show(p.shape, 'case');
  setTimeout(() => $('.case-close').focus({ preventScroll: true }), 50);
}

function closeCase() {
  if (!caseOpen) return;
  caseEl.classList.remove('open');
  root.classList.remove('case-open');
  caseEl.setAttribute('aria-hidden', 'true');
  caseOpen = false;
  lenis?.start();
  showSection($(`#${activeSection}`) || $('#work'));
  caseReturn?.focus({ preventScroll: true });
}

$$('[data-close]').forEach(b => b.addEventListener('click', closeCase));
addEventListener('keydown', e => { if (e.key === 'Escape') closeCase(); });
caseEl.addEventListener('click', e => {
  const b = e.target.closest('[data-to-model]');
  if (!b) return;
  closeCase();
  selectModel(b.dataset.toModel);
  lenis ? lenis.scrollTo('#lab', { duration: 1.4, offset: -NAV_CLEAR }) : $('#lab').scrollIntoView();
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
      selectModel(lab.pending || P.models[0].id);         // open on the first row of the list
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
  $('[data-variants]').innerHTML = row.models.length > 1 ? row.models.map(x =>
    `<button type="button" role="tab" data-variant="${x.id}" aria-selected="${x.id === id}">${esc(x.variant || x.name)}</button>`).join('') : '';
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
    lab.spin = m.type !== 'surface';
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

$('[data-pause]').addEventListener('click', e => {
  const on = e.currentTarget.getAttribute('aria-pressed') !== 'true';
  e.currentTarget.setAttribute('aria-pressed', String(on));
  e.currentTarget.textContent = on ? 'Resume motion' : 'Pause motion';
  if (field) field.paused = on;
});

boot();
