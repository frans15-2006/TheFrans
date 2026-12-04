import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const site = fileURLToPath(new URL('../', import.meta.url));
const html = readFileSync(path.join(site, 'index.html'), 'utf8');
const css = readFileSync(path.join(site, 'assets/css/home.css'), 'utf8');
const script = readFileSync(path.join(site, 'assets/js/home.js'), 'utf8');
const sitemap = readFileSync(path.join(site, 'sitemap.xml'), 'utf8');
const decode = text => text.replaceAll('&amp;', '&').replaceAll('&apos;', "'");

function classes() {
  const values = new Set();
  return {
    contains: value => values.has(value),
    toggle(value, force = !values.has(value)) {
      force ? values.add(value) : values.delete(value);
      return force;
    },
  };
}

function introHarness({ reduced = false, hidden = false } = {}) {
  const frames = new Map();
  const timers = new Map();
  const events = {};
  let nextId = 0;
  let readyCalls = 0;
  const intro = { style: {}, hidden: false, classList: { add() {} }, addEventListener: (event, fn) => { events[event] = fn; }, removeEventListener: event => { delete events[event]; } };
  const counter = { textContent: '00' };
  const bar = { style: {} };
  const document = { hidden, getElementById: id => ({ preloader: intro, plCounter: counter, plBar: bar })[id], addEventListener: (event, fn) => { events[event] = fn; }, removeEventListener: event => { delete events[event]; } };
  const window = { matchMedia: () => ({ matches: reduced }), __onPreloaderDone: () => { readyCalls++; }, addEventListener: (event, fn) => { events[event] = fn; }, removeEventListener: event => { delete events[event]; } };
  vm.runInNewContext(script.slice(0, script.indexOf('\n(() => {')), {
    document, window, performance: { now: () => 0 },
    requestAnimationFrame: fn => { const id = ++nextId; frames.set(id, fn); return id; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (fn, delay) => { const id = ++nextId; timers.set(id, { fn, delay }); return id; },
    clearTimeout: id => timers.delete(id)
  });
  return { intro, counter, bar, document, window, events, frames, timers, get readyCalls() { return readyCalls; },
    frame(time) { const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(time)); },
    timer(delay) { const match = [...timers].find(([, value]) => value.delay === delay); assert.ok(match, `Missing ${delay}ms timer`); timers.delete(match[0]); match[1].fn(); }
  };
}

test('intro counts monotonically to 100, then releases the page and stops all temporary work', () => {
  const h = introHarness();
  const counts = [Number(h.counter.textContent)];
  for (const time of [0, 120, 300, 500, 800]) { h.frame(time); counts.push(Number(h.counter.textContent)); }
  assert.equal(counts[0], 0);
  assert.equal(counts.at(-1), 100);
  assert.deepEqual(counts, [...counts].sort((a, b) => a - b));
  assert.equal(h.bar.style.transform, 'scaleX(1)');
  assert.equal(h.window.__preloaderDone, false);
  assert.equal(h.frames.size, 0);
  h.timer(80);
  const end = h.events.transitionend;
  end({ target: h.intro, propertyName: 'opacity' });
  end({ target: h.intro, propertyName: 'opacity' });
  assert.equal(h.readyCalls, 1);
  assert.equal(h.intro.style.display, 'none');
  assert.equal(h.frames.size + h.timers.size, 0);
  assert.deepEqual(Object.keys(h.events), []);
});

test('intro cannot strand the page when frames stall, the tab hides, or a user presses a key', () => {
  for (const action of ['timeout', 'hidden', 'keyboard']) {
    const h = introHarness();
    if (action === 'timeout') h.timer(1600);
    if (action === 'hidden') { h.document.hidden = true; h.events.visibilitychange(); }
    if (action === 'keyboard') h.events.keydown();
    assert.equal(h.window.__preloaderDone, true);
    assert.equal(h.readyCalls, 1);
    assert.equal(h.frames.size + h.timers.size, 0);
  }
});

test('reduced-motion and initially hidden pages bypass the animated intro', () => {
  for (const options of [{ reduced: true }, { hidden: true }]) {
    const h = introHarness(options);
    assert.equal(h.window.__preloaderDone, true);
    assert.equal(h.intro.hidden, true);
    assert.equal(h.frames.size + h.timers.size, 0);
  }
});

test('the archived clients keep their existing routes and keyboard behavior for restoration', () => {
  const archive = /<template id="archivedClients">([\s\S]*?)<\/template>/.exec(html);
  assert.ok(archive?.[1].includes('<section id="clients"'));
  assert.doesNotMatch(html.replace(archive[0], ''), /id="clients"|(?:href|data-target)="#clients"/);
  const cards = [...archive[1].matchAll(/<a class="mq-card"([^>]*)>.*?<span class="mq-name">(.*?)<\/span><\/a>/g)];
  assert.equal(cards.length, 146);
  let originals = 0;
  for (const [, attributes, name] of cards) {
    const href = /href="([^"]+)"/.exec(attributes)?.[1];
    assert.ok(href, `Missing link: ${name}`);
    assert.ok(existsSync(path.join(site, decode(href), 'index.html')), `Missing route: ${href}`);
    if (attributes.includes('aria-hidden="true"')) assert.match(attributes, /tabindex="-1"/);
    else { originals++; assert.doesNotMatch(attributes, /tabindex="-1"/); }
  }
  assert.equal(originals, 73);
  assert.doesNotMatch(html, /Beautyfeel Spa/);
});

test('sitemap includes About and references only existing pages', () => {
  assert.match(sitemap, /https:\/\/thefrans\.vercel\.app\/About\//);
  assert.doesNotMatch(sitemap, /beautyfeel-spa/);
  for (const [, value] of sitemap.matchAll(/<loc>(.*?)<\/loc>/g)) {
    const pathname = decodeURIComponent(new URL(decode(value)).pathname);
    const local = path.join(site, pathname);
    assert.ok(existsSync(path.extname(local) ? local : path.join(local, 'index.html')), value);
  }
});

test('persistent marquee control toggles pause and resume; keyboard focus has a static browsing path', () => {
  const clients = { classList: classes() };
  const toggle = { attributes: {}, handlers: {}, setAttribute(k, v) { this.attributes[k] = v; }, addEventListener(k, fn) { this.handlers[k] = fn; } };
  const fn = script.slice(script.indexOf('function initMarqueeControls()'), script.indexOf('\nif (!motionReady)'));
  vm.runInNewContext(`${fn}; initMarqueeControls();`, { lightMotion: false, document: { getElementById: id => id === 'clients' ? clients : toggle } });
  assert.equal(toggle.hidden, false);
  toggle.handlers.click();
  assert.equal(clients.classList.contains('clients-paused'), true);
  assert.equal(toggle.attributes['aria-pressed'], 'true');
  assert.equal(toggle.textContent, 'Resume animation');
  toggle.handlers.click();
  assert.equal(clients.classList.contains('clients-paused'), false);
  assert.equal(toggle.attributes['aria-pressed'], 'false');
  assert.equal(toggle.textContent, 'Pause animation');
  assert.match(css, /\.marquee-row:focus-within[^}]*animation-play-state:paused/);
  assert.match(css, /\.marquee-row:focus-within[^}]*overflow-x:auto/);
  assert.match(css, /\.marquee-row:focus-within \.marquee-track[^}]*animation:none/);
});

test('primary navigation source order follows the visible desktop reading order', () => {
  const nav = /<nav aria-label="Primary navigation">([\s\S]*?)<\/nav>/.exec(html);
  assert.ok(nav);
  assert.deepEqual([...nav[1].matchAll(/<a href="([^"]+)"/g)].map(anchor => anchor[1]), [
    '#hero', '#about', '#skills', '#projects', '#contact'
  ]);
});

test('mobile navigation focuses the opened menu and releases scroll lock on resize, contact, and leaving the header', () => {
  const attributes = { 'aria-expanded': 'false' };
  const hamburger = { classList: classes(), handlers: {}, getAttribute: k => attributes[k], setAttribute: (k, v) => { attributes[k] = String(v); }, addEventListener(k, fn) { this.handlers[k] = fn; }, focus() {} };
  const navigation = { handlers: {}, addEventListener(event, fn) { this.handlers[event] = fn; }, contains: node => !!node.inside };
  let focused = false;
  const firstLink = { focus: ({ preventScroll }) => { assert.equal(preventScroll, true); focused = true; } };
  const navLinks = { classList: classes(), querySelector: () => firstLink, querySelectorAll: () => [], closest: () => navigation };
  const documentHandlers = {};
  const mediaHandlers = {};
  const body = { style: {} };
  const contact = { addEventListener(event, handler) { this[event] = handler; } };
  let stopped = false;
  const document = { body, getElementById: id => id === 'navHamburger' ? hamburger : navLinks, querySelector: () => contact, querySelectorAll: () => [], addEventListener: (event, fn) => { documentHandlers[event] = fn; } };
  const window = { matchMedia: () => ({ addEventListener: (name, fn) => { mediaHandlers[name] = fn; } }), addEventListener() {} };
  vm.runInNewContext(script.slice(script.indexOf('const hamburger ='), script.indexOf('const archToggle =')), { document, window, IntersectionObserver: class { observe() {} }, lenis: { stop: () => { stopped = true; }, start: () => { stopped = false; } } });
  hamburger.handlers.click();
  assert.equal(focused, true);
  assert.equal(body.style.overflow, 'hidden');
  assert.equal(stopped, true);
  mediaHandlers.change({ matches: false });
  assert.equal(body.style.overflow, '');
  assert.equal(stopped, false);
  assert.equal(attributes['aria-expanded'], 'false');
  assert.equal(navLinks.classList.contains('mobile-open'), false);
  hamburger.handlers.click();
  contact.click();
  assert.equal(stopped, false);
  assert.equal(body.style.overflow, '');
  assert.equal(attributes['aria-expanded'], 'false');
  hamburger.handlers.click();
  navigation.handlers.focusout({ relatedTarget: { inside: true } });
  assert.equal(attributes['aria-expanded'], 'true');
  navigation.handlers.focusout({ relatedTarget: { inside: false } });
  assert.equal(body.style.overflow, '');
  assert.equal(stopped, false);
  hamburger.handlers.click();
  documentHandlers.pointerdown({ target: { inside: false } });
  assert.equal(attributes['aria-expanded'], 'false');
  assert.equal(stopped, false);
});

test('walkthroughs follow scroll visibility and pointer clicks keep playback running', () => {
  const preferenceListeners = [];
  const preference = {
    matches: false,
    addEventListener(event, listener) {
      assert.equal(event, 'change');
      preferenceListeners.push(listener);
    },
    setReducedMotion(matches) {
      this.matches = matches;
      preferenceListeners.forEach(listener => listener({ matches }));
    },
  };
  const cards = [true, false].map(hasAudio => {
    const handlers = {};
    const video = {
      paused: true,
      muted: true,
      hasAttribute: name => name === 'data-silent' && !hasAudio,
      addEventListener: (event, fn) => { handlers[event] = fn; },
      play() { this.paused = false; return Promise.resolve(); },
      pause() { this.paused = true; },
    };
    const button = {
      parentElement: { querySelector: () => ({ textContent: 'Walkthrough' }) },
      querySelector: () => video,
      addEventListener: (event, fn) => { handlers[event] = fn; },
    };
    return { video, button, handlers, hasAudio };
  });
  const observers = new Map();
  class Observer {
    constructor(callback, options) {
      assert.equal(options.threshold, 0.5);
      this.callback = callback;
    }
    observe(video) { observers.set(video, ratio => this.callback([{ intersectionRatio: ratio }])); }
  }
  const start = script.indexOf('const walkthroughMotionPreference =');
  const end = script.indexOf('\nfunction initHeaderMedia()', start);
  vm.runInNewContext(script.slice(start, end), {
    document: { querySelectorAll: () => cards.map(card => card.button) },
    matchMedia: () => preference,
    IntersectionObserver: Observer,
  });

  for (const { video, handlers, hasAudio } of cards) {
    const show = observers.get(video);
    assert.equal(video.paused, true);
    show(0.5);
    assert.equal(video.paused, false);
    handlers.click({ detail: 1 });
    assert.equal(video.paused, false);
    assert.equal(video.muted, !hasAudio);
    assert.equal(video.volume, 0.25);
    handlers.click({ detail: 2 });
    assert.equal(video.paused, false);
    handlers.click({ detail: 0 });
    assert.equal(video.paused, true, 'keyboard and assistive activation can pause');
    show(0);
    show(0.6);
    assert.equal(video.paused, false);
    show(0.49);
    assert.equal(video.paused, true);
    let contextMenuPrevented = false;
    handlers.contextmenu({ preventDefault: () => { contextMenuPrevented = true; } });
    assert.equal(contextMenuPrevented, true);
  }

  observers.get(cards[0].video)(0.5);
  assert.equal(cards[0].video.paused, false);
  preference.setReducedMotion(true);
  assert.equal(cards[0].video.paused, true, 'enabling reduced motion pauses an already playing video');
  preference.setReducedMotion(false);
  assert.equal(cards[0].video.paused, false, 'autoplay resumes on a visible video when motion is allowed');
  assert.equal(cards[1].video.paused, true, 'offscreen videos remain paused on motion preference changes');
  preference.setReducedMotion(true);
  for (const { video, handlers } of cards) {
    observers.get(video)(0.5);
    assert.equal(video.paused, true, 'reduced motion disables scroll autoplay');
    handlers.click({ detail: 1 });
    assert.equal(video.paused, false, 'a user can start playback explicitly');
    handlers.click({ detail: 1 });
    assert.equal(video.paused, true, 'a user can also stop manually started playback');
  }
});

test('the decorative header GIF autoplays and respects reduced motion without a playback control', () => {
  const fn = script.slice(script.indexOf('function initHeaderMedia()'), script.indexOf('function initHeaderScroll()'));
  function setup(reduced = false) {
    const events = {}, imageAttributes = { src: '/still.png' };
    let changes = 0;
    const image = { dataset: { poster: '/still.png', animation: '/loop.gif' }, getAttribute: key => imageAttributes[key], setAttribute(key, value) { changes++; imageAttributes[key] = value; } };
    const document = { hidden: false, documentElement: { classList: classes() }, getElementById: id => id === 'headerMediaImage' ? image : null, addEventListener: (event, fn) => { events[event] = fn; } };
    const preference = { matches: reduced, addEventListener: (event, fn) => { events.preference = fn; } };
    vm.runInNewContext(fn + '\ninitHeaderMedia();', { document, window: { matchMedia: () => preference, addEventListener: (event, fn) => { events[event] = fn; } } });
    return { events, preference, document, imageAttributes, get changes() { return changes; } };
  }
  const h = setup();
  assert.equal(h.imageAttributes.src, '/loop.gif');
  h.events.pageshow();
  assert.equal(h.changes, 1);
  h.document.documentElement.classList.toggle('phone-welcome-open', true); h.events.pageshow();
  assert.equal(h.imageAttributes.src, '/still.png');
  h.document.documentElement.classList.toggle('phone-welcome-open', false); h.events['portfolio-welcome-close']();
  assert.equal(h.imageAttributes.src, '/loop.gif');
  h.document.hidden = true; h.events.visibilitychange();
  assert.equal(h.imageAttributes.src, '/still.png');
  h.document.hidden = false; h.events.visibilitychange();
  assert.equal(h.imageAttributes.src, '/loop.gif');
  h.preference.matches = true; h.events.preference();
  assert.equal(h.imageAttributes.src, '/still.png');
  h.preference.matches = false; h.events.preference();
  assert.equal(h.imageAttributes.src, '/loop.gif');
  assert.match(html, /<span class="header-media" aria-hidden="true">/);
  assert.doesNotMatch(html, /header-media-icon|Pause header animation/);
  const reduced = setup(true);
  assert.equal(reduced.imageAttributes.src, '/still.png');
  assert.equal(reduced.changes, 0);
});

test('section links follow rendered scroll position and remeasure after layout changes', () => {
  let scrollY = 0;
  let layoutShift = 0;
  let layoutReads = 0;
  let onResize;
  const events = {};
  const frames = [];
  const ids = ['hero', 'about', 'skills', 'projects', 'contact'];
  const targets = ids.map((id, index) => ({
    id,
    getBoundingClientRect() {
      layoutReads++;
      return { top: index * 1000 + (id === 'projects' ? layoutShift : 0) - scrollY };
    }
  }));
  const dots = ids.map(id => ({
    hash: '#' + id, classList: classes(), attributes: {},
    setAttribute(key, value) { this.attributes[key] = value; },
    removeAttribute(key) { delete this.attributes[key]; }
  }));
  const links = ids.map(id => ({
    attributes: { href: '#' + id },
    getAttribute(key) { return this.attributes[key]; },
    setAttribute(key, value) { this.attributes[key] = value; },
    removeAttribute(key) { delete this.attributes[key]; }
  }));
  const rail = { querySelectorAll: () => dots };
  const document = {
    body: {}, documentElement: { scrollHeight: 4600 },
    getElementById: id => id === 'sectionRail' ? rail : targets.find(target => target.id === id),
    querySelectorAll: () => links
  };
  class ResizeObserver {
    constructor(callback) { onResize = callback; }
    observe() {}
  }
  vm.runInNewContext(script.slice(script.indexOf('function initSectionRail()'), script.lastIndexOf('\n})();')) + '\ninitSectionRail();', {
    document, window: { ResizeObserver, innerHeight: 1000, get scrollY() { return scrollY; }, addEventListener: (event, handler) => { events[event] = handler; } },
    requestAnimationFrame: handler => frames.push(handler), ResizeObserver,
  });
  function active(id) {
    assert.deepEqual(dots.filter(dot => dot.classList.contains('active')).map(dot => dot.hash), ['#' + id]);
    assert.equal(dots[ids.indexOf(id)].attributes['aria-current'], 'location');
    assert.deepEqual(links.filter(link => link.attributes['aria-current']).map(link => link.attributes.href), ['#' + id]);
  }
  function scrollTo(y) { scrollY = y; events.scroll(); frames.shift()(); }
  for (const id of ids) assert.ok(html.includes(`<a class="rail-dot" href="#${id}">`));
  active('hero');
  scrollTo(500); active('hero'); // Next section is visible, but not yet being read.
  scrollTo(887); active('hero');
  scrollTo(888); active('about');
  scrollTo(2000); active('skills');
  scrollTo(3000); active('projects');
  scrollTo(2887); active('skills');
  scrollTo(3500); active('projects');
  scrollTo(3600); active('contact'); // Short final section cannot reach the reading line.
  scrollTo(0); active('hero');
  events.scroll(); events.scroll();
  assert.equal(frames.length, 1); // Coalesce scroll events and do no work when idle.
  frames.shift()();
  assert.equal(frames.length, 0);
  assert.equal(layoutReads, ids.length, 'scrolling does not remeasure sections');
  scrollTo(3000); active('projects');
  layoutShift = 200;
  onResize();
  frames.shift()();
  active('skills');
  assert.equal(layoutReads, ids.length * 2);
});

test('architecture disclosure opens from evidence links and URL fragments', () => {
  assert.match(html, /id="archDiagram" aria-hidden="true"/);
  const attributes = {};
  const diagram = { classList: classes(), setAttribute: (key, value) => { attributes[key] = value; } };
  const toggle = { classList: classes(), addEventListener(event, fn) { this.click = fn; }, setAttribute: (key, value) => { attributes[key] = value; } };
  const evidence = { addEventListener(event, fn) { this.click = fn; } };
  const events = {};
  const window = { location: { hash: '' }, addEventListener: (event, fn) => { events[event] = fn; } };
  const context = { document: { getElementById: id => id === 'archToggle' ? toggle : diagram, querySelectorAll: () => [evidence] }, window };
  const disclosure = script.slice(script.indexOf('const archToggle ='), script.indexOf('\ninitSectionRail();'));
  vm.runInNewContext(disclosure, context);
  toggle.click();
  assert.equal(attributes['aria-expanded'], 'true');
  assert.equal(attributes['aria-hidden'], 'false');
  toggle.click();
  assert.equal(attributes['aria-expanded'], 'false');
  assert.equal(attributes['aria-hidden'], 'true');
  evidence.click();
  assert.equal(attributes['aria-hidden'], 'false');
  toggle.click();
  window.location.hash = '#archDiagram';
  events.hashchange();
  assert.equal(attributes['aria-hidden'], 'false');
  toggle.click();
  vm.runInNewContext(disclosure, { ...context });
  assert.equal(attributes['aria-hidden'], 'false');
});

function heroHarness({ top = 0, pixelRatio = 1, desktop = true, reduced = false, welcome = false, saveData = false } = {}) {
  let draws = 0;
  let contextRequests = 0;
  let observer;
  let frameNumber = 0;
  let now = 0;
  const frames = new Map();
  const uniforms = new Map();
  const documentEvents = {};
  const windowEvents = {};
  const mediaEvents = {};
  const media = { matches: !desktop, addEventListener: (key, fn) => { mediaEvents[key] = fn; } };
  const motionEvents = {};
  const motion = { matches: reduced, addEventListener: (key, fn) => { motionEvents[key] = fn; } };
  const gl = new Proxy({
    drawArrays: () => draws++, getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: (_, name) => name, uniform1f: (name, value) => uniforms.set(name, value),
  }, { get: (target, key) => target[key] || (() => ({})) });
  const sceneEvents = {};
  const heroEvents = {};
  const scene = {
    getBoundingClientRect: () => ({ top, bottom: top + 5500 }),
    addEventListener: (key, fn) => { sceneEvents[key] = fn; },
  };
  const hero = {
    getBoundingClientRect: () => ({ top, bottom: top + 900 }),
    addEventListener: (key, fn) => { heroEvents[key] = fn; },
  };
  const frame = { clientWidth: 1200, clientHeight: 800 };
  const canvas = { parentElement: frame, getContext: () => { contextRequests++; return gl; }, classList: { add() {} } };
  const elements = { landingScene: scene, hero, heroCanvas: canvas };
  const document = {
    hidden: false, documentElement: { classList: { contains: name => welcome && name === 'phone-welcome-open' } },
    getElementById: id => elements[id],
    addEventListener: (key, fn) => { documentEvents[key] = fn; },
  };
  const observed = [];
  class Observer {
    constructor(callback) { observer = callback; }
    observe(target) { observed.push(target); }
  }
  const window = { innerHeight: 800, devicePixelRatio: pixelRatio, IntersectionObserver: Observer, matchMedia: query => query.includes('reduced-motion') ? motion : media, addEventListener: (key, fn) => { windowEvents[key] = fn; } };
  const requestAnimationFrame = callback => { frames.set(++frameNumber, callback); return frameNumber; };
  const cancelAnimationFrame = id => frames.delete(id);
  const fn = script.slice(script.indexOf('function createHeroRenderer('), script.indexOf('\nfunction initAmbientOrb()'));
  vm.runInNewContext(`${fn}; initHeroCanvas();`, { navigator: { connection: { saveData } }, document, window, IntersectionObserver: Observer, performance: { now: () => now }, requestAnimationFrame, cancelAnimationFrame, setTimeout() {} });
  return {
    get draws() { return draws; },
    get contextRequests() { return contextRequests; },
    frames, canvas, sceneEvents, heroEvents, documentEvents, windowEvents, uniforms,
    observedScene: () => observed.includes(scene),
    observedHero: () => observed.includes(hero),
    intersectScene: value => observer([{ target: scene, isIntersecting: value }]),
    intersectHero: value => observer([{ target: hero, isIntersecting: value }]),
    visibility: hidden => { document.hidden = hidden; documentEvents.visibilitychange(); },
    page: event => windowEvents[event](),
    viewport: desktop => { media.matches = !desktop; mediaEvents.change(); },
    resizeFrame(width, height) {
      frame.clientWidth = width;
      frame.clientHeight = height;
      windowEvents.resize();
    },
    reducedMotion: matches => { motion.matches = matches; motionEvents.change(); },
    dismissWelcome: () => { welcome = false; documentEvents['portfolio-welcome-close'](); },
    tick(delta = 16) {
      now += delta;
      const [id, callback] = frames.entries().next().value;
      frames.delete(id);
      callback(now);
    },
  };
}

test('one decorative background frame spans the hero, main content, and footer', () => {
  assert.equal((html.match(/<canvas\b[^>]*\bid="heroCanvas"/g) ?? []).length, 1);
  assert.match(html, /id="landingScene">\s*<div class="landing-backdrop" aria-hidden="true">\s*<div class="landing-frame">\s*<canvas id="heroCanvas"><\/canvas>\s*<\/div>\s*<\/div>\s*<header id="hero">[\s\S]*?<main id="main-content"[\s\S]*?<\/main>\s*<footer id="footer">[\s\S]*?<\/footer>\s*<\/div>/);
  assert.match(css, /\.landing-frame\s*\{[^}]*position:\s*sticky/);
});

test('ambient waves have no pointer controls and avoid high-DPI framebuffer multiplication', () => {
  const state = heroHarness({ pixelRatio: 2 });
  for (const handlers of [state.sceneEvents, state.heroEvents, state.documentEvents, state.windowEvents]) {
    assert.equal(handlers.mousemove, undefined);
    assert.equal(handlers.pointermove, undefined);
  }
  assert.equal(state.canvas.width, 1200);
  assert.equal(state.canvas.height, 800, 'uses the frame height rather than the hero or scene height');
  assert.equal(state.draws, 1);
  state.tick();
  assert.equal(state.draws, 2, 'ambient motion continues without pointer events');
});

test('the shared shader uses fewer pixels and frames below the hero and stops outside the scene', () => {
  const state = heroHarness();
  assert.equal(state.observedScene(), true);
  assert.equal(state.observedHero(), true);
  assert.equal(state.draws, 1);
  state.tick();
  assert.equal(state.draws, 2);
  const heroTime = state.uniforms.get('uTime');
  state.intersectHero(false);
  state.tick(100);
  assert.equal(state.canvas.width, 780);
  assert.equal(state.canvas.height, 520);
  const contentDraws = state.draws;
  assert.ok(contentDraws > 2, 'the same animation continues inside the main content');
  assert.ok(state.uniforms.get('uTime') > heroTime, 'the shader clock carries through the hero boundary');
  assert.equal(state.contextRequests, 1);
  state.tick(16);
  state.tick(25);
  assert.equal(state.draws, contentDraws);
  state.tick(1);
  assert.equal(state.draws, contentDraws + 1, 'content draws at the 42ms threshold');
  assert.equal(state.frames.size, 1);
  const staleCallback = state.frames.values().next().value;
  state.intersectScene(false);
  assert.equal(state.frames.size, 0);
  staleCallback();
  assert.equal(state.draws, contentDraws + 1);
  assert.equal(state.frames.size, 0);
  state.intersectScene(true);
  assert.equal(state.draws, contentDraws + 2);
  assert.equal(state.contextRequests, 1, 'reentering the scene reuses the renderer');
  state.intersectHero(true);
  state.tick();
  assert.equal(state.canvas.width, 1200);
  assert.equal(state.canvas.height, 800);
});

test('the shared shader suspends in inactive tabs and resumes a single render loop', () => {
  const state = heroHarness();
  state.intersectHero(false);
  state.visibility(true);
  assert.equal(state.frames.size, 0);
  state.intersectScene(false);
  state.intersectScene(true);
  assert.equal(state.draws, 1);
  state.visibility(false);
  assert.equal(state.draws, 2);
  state.visibility(false);
  assert.equal(state.frames.size, 1, 'must not create duplicate render loops');
  state.page('pagehide');
  assert.equal(state.frames.size, 0);
  state.page('pageshow');
  assert.equal(state.draws, 3);
  assert.equal(state.frames.size, 1);
});

test('loading directly in the content or footer uses the 42ms frame budget', () => {
  const content = heroHarness({ top: -1000 });
  const footer = heroHarness({ top: -5100 });
  for (const state of [content, footer]) {
    assert.equal(state.contextRequests, 1);
    assert.equal(state.canvas.width, 780);
    assert.equal(state.canvas.height, 520);
    assert.equal(state.draws, 1);
    state.tick(41);
    assert.equal(state.draws, 1);
    state.tick(1);
    assert.equal(state.draws, 2);
  }
  const outside = heroHarness({ top: -5600 });
  assert.equal(outside.contextRequests, 0);
  assert.equal(outside.draws, 0);
  assert.equal(outside.frames.size, 0);
});

test('viewport changes reuse the renderer and still respect reduced motion', () => {
  const state = heroHarness({ desktop: false, reduced: true });
  assert.equal(state.contextRequests, 0);
  state.viewport(true);
  assert.equal(state.contextRequests, 0, 'widening still respects reduced motion');
  state.reducedMotion(false);
  assert.equal(state.draws, 1);
  state.viewport(false);
  state.tick();
  assert.equal(state.canvas.width, 600);
  assert.equal(state.uniforms.get('uQuiet'), 1);
  state.viewport(true);
  state.tick();
  assert.equal(state.canvas.width, 1200);
  assert.equal(state.uniforms.get('uQuiet'), 0);
  assert.equal(state.contextRequests, 1, 'returning to desktop reuses the renderer');
  assert.equal(state.draws, 3);
  assert.equal(state.frames.size, 1);
});

test('a phone canvas keeps its existing frame until resize and redraw can run together', () => {
  const state = heroHarness({ desktop: false });
  assert.match(css, /\.landing-frame\{height:100lvh\}/);
  state.resizeFrame(390, 820);
  state.resizeFrame(390, 844);
  assert.equal(state.canvas.width, 600);
  assert.equal(state.canvas.height, 400);
  assert.equal(state.draws, 1);
  assert.equal(state.frames.size, 1);
  state.tick();
  assert.equal(state.canvas.width, 195);
  assert.equal(state.canvas.height, 422);
  assert.equal(state.draws, 2);
});

test('phone waves start after the welcome and keep their smaller frame budget throughout the scene', () => {
  const state = heroHarness({ desktop: false, pixelRatio: 2, welcome: true });
  assert.equal(state.contextRequests, 0);
  state.dismissWelcome();
  assert.equal(state.canvas.width, 600);
  assert.equal(state.canvas.height, 400);
  assert.equal(state.uniforms.get('uQuiet'), 1);
  assert.equal(state.draws, 1);
  state.tick();
  assert.equal(state.draws, 1, 'skips a frame at high refresh rates');
  state.tick();
  assert.equal(state.draws, 2);
  state.intersectHero(false);
  state.tick(100);
  const contentDraws = state.draws;
  assert.ok(contentDraws > 2);
  state.tick();
  assert.equal(state.draws, contentDraws);
  state.tick();
  assert.equal(state.draws, contentDraws + 1, 'phone content uses the same 32ms threshold as the hero');
  state.reducedMotion(true);
  assert.equal(state.frames.size, 0);
  assert.equal(heroHarness({ desktop: false, saveData: true }).contextRequests, 0);
});

test('changing motion preference stops GPU work immediately and resumes only in the active visible scene', () => {
  const state = heroHarness();
  const staleFrame = [...state.frames.values()][0];
  state.reducedMotion(true);
  assert.equal(state.frames.size, 0);
  staleFrame();
  assert.equal(state.draws, 1);
  state.visibility(true);
  state.reducedMotion(false);
  assert.equal(state.frames.size, 0);
  state.visibility(false);
  assert.equal(state.draws, 2);
  state.reducedMotion(false);
  assert.equal(state.frames.size, 1);
});

test('the brightest shader output behind the scrim preserves readable hero contrast', () => {
  const goldStrength = Number(/smoothstep\(0\.2, 0\.7, n\) \* ([\d.]+)/.exec(script)[1]);
  const highlightStrength = Number(/smoothstep\(0\.75, 0\.95, n\) \* ([\d.]+)/.exec(script)[1]);
  const scrimRule = /\.landing-frame::after\s*\{([^}]*)\}/.exec(css)[1];
  const scrimOpacity = Number(/rgba\(8,\s*8,\s*8,\s*([\d.]+)\) 100%/.exec(scrimRule)[1]);
  const bg = [8, 8, 8], gold = [240, 165, 0], white = [234, 234, 234];
  const brightest = bg.map((value, i) => ((value * (1 - goldStrength) + gold[i] * goldStrength) * (1 - highlightStrength) + white[i] * highlightStrength) * (1 - scrimOpacity) + 8 * scrimOpacity);
  const luminance = rgb => rgb.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
  const contrast = rgb => (luminance(rgb) + .05) / (luminance(brightest) + .05);
  assert.ok(contrast(gold) >= 4.5, 'gold name must remain distinguishable from the animation');
  assert.ok(contrast([196, 196, 196]) >= 4.5, 'hero description must remain readable');
});
