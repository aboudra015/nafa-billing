/**
 * Micro-interactions des pages publiques (connexion, inscription, paiement) : copie en ligne du kit
 * ui-motion (sans dépendance, ~3,5 Ko gzip). Intégré en chaînes car l'image Docker ne contient que dist/.
 * Coupé au doigt et avec prefers-reduced-motion. Jamais dans l'espace marchand (/dashboard).
 */
import { raw, type Safe } from './html.js';

const UI_MOTION_CSS = `/*! ui-motion — styles. Personnalisez via les variables ci-dessous. */
:root {
  --um-accent: #0b5d4b;
  --um-accent-contrast: #ffffff;
  --um-spotlight: rgba(255, 255, 255, 0.14);
  --um-spotlight-size: 420px;
  --um-cursor: var(--um-accent);
  --um-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --um-nav-h: 64px;
}

/* 1. Magnetic Button */
:where([data-um-magnetic]) {
  transition: transform 0.35s var(--um-ease);
  will-change: transform;
}

/* 2. Cursor Spotlight */
:where([data-um-spotlight]) { position: relative; isolation: isolate; }
:where([data-um-spotlight])::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.4s ease;
  background: radial-gradient(var(--um-spotlight-size) circle at var(--um-x, 50%) var(--um-y, 50%), var(--um-spotlight), transparent 70%);
}
:where([data-um-spotlight].um-spot-on)::before { opacity: 1; }

/* 3. Tilt Card */
:where([data-um-tilt]) {
  position: relative;
  transform-style: preserve-3d;
  transition: transform 0.5s var(--um-ease), box-shadow 0.3s ease;
}
/* Spécificité volontaire : prime sur la transition lente de Scroll Reveal et sur celles du site. */
[data-um-tilt].um-tilting {
  transition: transform 0.08s linear, box-shadow 0.3s ease;
  box-shadow: 0 18px 40px -18px rgba(16, 24, 40, 0.35);
}
:where([data-um-tilt])::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.3s ease;
  background: radial-gradient(circle at var(--um-gx, 50%) var(--um-gy, 50%), rgba(255, 255, 255, 0.22), transparent 55%);
}
:where([data-um-tilt].um-tilting)::after { opacity: 1; }

/* 4. Scroll Reveal */
:where(html.um-ready:not(.um-reduced)) :where([data-um-reveal]) {
  opacity: 0;
  transform: translate3d(0, 24px, 0);
  transition: opacity 0.7s var(--um-ease), transform 0.7s var(--um-ease);
}
:where(html.um-ready:not(.um-reduced)) :where([data-um-reveal="fade"]) { transform: none; }
:where(html.um-ready:not(.um-reduced)) :where([data-um-reveal="left"]) { transform: translate3d(-32px, 0, 0); }
:where(html.um-ready:not(.um-reduced)) :where([data-um-reveal="right"]) { transform: translate3d(32px, 0, 0); }
:where(html.um-ready:not(.um-reduced)) :where([data-um-reveal="zoom"]) { transform: scale(0.94); }
:where(html.um-ready) :where([data-um-reveal].um-in) { opacity: 1; transform: none; }

/* 5. Sticky Nav */
:where([data-um-sticky-nav]) {
  position: sticky;
  top: 0;
  z-index: 50;
  transition: box-shadow 0.3s ease, transform 0.35s var(--um-ease), backdrop-filter 0.3s ease;
}
:where([data-um-sticky-nav].um-scrolled) {
  box-shadow: 0 6px 24px -12px rgba(16, 24, 40, 0.35);
  backdrop-filter: saturate(1.4) blur(8px);
}
:where([data-um-sticky-nav].um-nav-hidden) { transform: translateY(-100%); }

/* 6. Hover Feedback */
:where([data-um-hover]) {
  position: relative;
  overflow: hidden;
  transition: transform 0.2s var(--um-ease), box-shadow 0.2s ease, filter 0.2s ease;
}
@media (hover: hover) {
  :where([data-um-hover]):hover { transform: translateY(-2px); box-shadow: 0 10px 22px -12px rgba(16, 24, 40, 0.45); }
}
:where([data-um-hover]):active { transform: translateY(0) scale(0.97); }
:where([data-um-magnetic][data-um-hover]):hover { box-shadow: 0 10px 22px -12px rgba(16, 24, 40, 0.45); }
.um-ripple {
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
  background: currentColor;
  opacity: 0.22;
  transform: scale(0);
  animation: um-ripple 0.6s var(--um-ease) forwards;
}
@keyframes um-ripple { to { transform: scale(1); opacity: 0; } }

/* 7. Dropdown Menu */
:where([data-um-dropdown]) { position: relative; }
:where([data-um-dropdown-menu]) {
  position: absolute;
  top: calc(100% + 8px);
  left: 0;
  min-width: 200px;
  z-index: 60;
  opacity: 0;
  visibility: hidden;
  transform: translateY(-6px) scale(0.98);
  transform-origin: top left;
  transition: opacity 0.18s ease, transform 0.22s var(--um-ease), visibility 0s linear 0.22s;
}
:where([data-um-dropdown].um-open) :where([data-um-dropdown-menu]) {
  opacity: 1;
  visibility: visible;
  transform: none;
  transition: opacity 0.18s ease, transform 0.22s var(--um-ease), visibility 0s;
}
:where([data-um-dropdown-trigger]) .um-caret { display: inline-block; transition: transform 0.2s var(--um-ease); }
:where([data-um-dropdown].um-open) .um-caret { transform: rotate(180deg); }

/* 8. Custom Cursor (seulement après activation par le script, jamais sur écran tactile) */
html.um-cursor-on, html.um-cursor-on * { cursor: none; }
html.um-cursor-on.um-cursor-text, html.um-cursor-on.um-cursor-text * { cursor: auto; }
html.um-cursor-on :is(input, textarea, select, [contenteditable]) { cursor: text; }
html.um-cursor-on select { cursor: pointer; }
.um-cursor-dot, .um-cursor-ring {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 2147483646;
  pointer-events: none;
  border-radius: 50%;
}
.um-cursor-dot {
  width: 8px;
  height: 8px;
  margin: -4px 0 0 -4px;
  background: var(--um-cursor);
}
.um-cursor-ring {
  width: 36px;
  height: 36px;
  margin: -18px 0 0 -18px;
  border: 1.5px solid var(--um-cursor);
  opacity: 0.55;
  transition: width 0.25s var(--um-ease), height 0.25s var(--um-ease), margin 0.25s var(--um-ease), opacity 0.2s ease, background-color 0.2s ease;
}
.um-cursor-ring.um-cursor-hot {
  width: 56px;
  height: 56px;
  margin: -28px 0 0 -28px;
  opacity: 0.35;
  background-color: var(--um-cursor);
}
.um-cursor-ring.um-cursor-down { width: 28px; height: 28px; margin: -14px 0 0 -14px; }
html.um-cursor-text .um-cursor-dot, html.um-cursor-text .um-cursor-ring,
html.um-cursor-out .um-cursor-dot, html.um-cursor-out .um-cursor-ring { opacity: 0; }

/* 9. Smooth Scrolling */
html.um-smooth { scroll-behavior: smooth; }
/* Les ancres ne passent pas sous la barre collante. Un scroll-padding-top défini en ligne par le site prime. */
:where(html.um-has-nav) { scroll-padding-top: calc(var(--um-nav-h) + 12px); }

/* 10. Back-to-Top */
.um-btt {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 70;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--um-accent);
  color: var(--um-accent-contrast);
  box-shadow: 0 10px 24px -10px rgba(16, 24, 40, 0.5);
  opacity: 0;
  visibility: hidden;
  transform: translateY(16px);
  transition: opacity 0.3s ease, transform 0.3s var(--um-ease), visibility 0s linear 0.3s;
  cursor: pointer;
}
.um-btt.um-btt-show { opacity: 1; visibility: visible; transform: none; transition: opacity 0.3s ease, transform 0.3s var(--um-ease), visibility 0s; }
.um-btt:focus-visible { outline: 3px solid var(--um-accent); outline-offset: 3px; }
.um-btt svg { width: 100%; height: 100%; fill: none; stroke: currentColor; stroke-width: 2.5; stroke-linecap: round; stroke-linejoin: round; }
.um-btt-track { stroke: rgba(255, 255, 255, 0.25); }
.um-btt-progress {
  transform: rotate(-90deg);
  transform-origin: 50% 50%;
  stroke-dasharray: 132;
  stroke-dashoffset: calc(132 - 132 * var(--um-progress, 0));
}

@media (prefers-reduced-motion: reduce) {
  :where([data-um-magnetic], [data-um-tilt], [data-um-hover], [data-um-sticky-nav]) { transition: none; transform: none; }
  .um-ripple { display: none; }
}
@media print { .um-btt, .um-cursor-dot, .um-cursor-ring { display: none; } }
`;

const UI_MOTION_JS = `/*!
 * ui-motion — 10 micro-interactions sans dépendance (≈ 6 Ko minifié).
 * Magnetic Button · Cursor Spotlight · Tilt Card · Scroll Reveal · Sticky Nav ·
 * Hover Feedback · Dropdown Menu · Custom Cursor · Smooth Scrolling · Back-to-Top.
 *
 * Tout est piloté par des attributs data-um-* et se rebranche tout seul sur les
 * éléments ajoutés plus tard (React, Next.js, Angular, rendu serveur).
 * Respecte prefers-reduced-motion ; les effets de pointeur ne s'activent que
 * sur souris/pavé (pointer: fine), jamais au doigt.
 *
 * Usage :
 *   import { initUIMotion } from "./ui-motion.js";   // + ui-motion.css
 *   const stop = initUIMotion({ cursor: true, backToTop: { label: "Haut de page" } });
 *
 * Attributs :
 *   data-um-magnetic[="0.35"]     bouton attiré par la souris (force 0–1)
 *   data-um-spotlight             halo lumineux qui suit la souris dans la zone
 *   data-um-tilt[="8"]            carte inclinée en 3D (angle max en degrés)
 *   data-um-reveal[="fade|left|right|zoom"]  apparition au défilement (défaut : vers le haut)
 *     data-um-delay="120"         retard en ms ; data-um-stagger="80" sur le parent = cascade
 *     left/right décalent de 32 px : à éviter sur un bloc collé au bord (débordement mobile)
 *   data-um-sticky-nav[="hide"]   barre collante, ombre au défilement ("hide" : masquée en descendant)
 *   data-um-hover                 élévation au survol + onde au clic
 *   data-um-dropdown[="hover"]    menu déroulant ; enfants data-um-dropdown-trigger et data-um-dropdown-menu
 *                                 (clavier : ↓ ouvre, ↑↓ naviguent, Échap ferme ; "hover" : ouvre au survol)
 * Variables CSS : --um-accent, --um-accent-contrast, --um-cursor, --um-spotlight, --um-spotlight-size.
 */

function mq(q) {
  return typeof window !== "undefined" && window.matchMedia ? window.matchMedia(q).matches : false;
}

function num(v, d) {
  var n = parseFloat(v);
  return isNaN(n) ? d : n;
}

/**
 * @param {{
 *   root?: ParentNode,
 *   cursor?: boolean,
 *   smoothScroll?: boolean,
 *   backToTop?: false | { label?: string, threshold?: number },
 *   revealThreshold?: number
 * }} [options]
 * @returns {() => void} fonction qui retire tous les écouteurs et éléments ajoutés
 */
export function initUIMotion(options) {
  if (typeof window === "undefined" || typeof document === "undefined") return function () {};
  var opts = options || {};
  var root = opts.root || document;
  var html = document.documentElement;
  var reduced = mq("(prefers-reduced-motion: reduce)");
  var finePointer = mq("(hover: hover) and (pointer: fine)");
  var cleanups = [];

  function on(el, type, fn, o) {
    el.addEventListener(type, fn, o);
    cleanups.push(function () { el.removeEventListener(type, fn, o); });
  }

  html.classList.add("um-ready");
  if (reduced) html.classList.add("um-reduced");

  /* ---------- 1. Magnetic Button ---------- */
  function bindMagnetic(el) {
    if (reduced || !finePointer) return;
    var strength = num(el.getAttribute("data-um-magnetic"), 0.35);
    var raf = 0;
    on(el, "pointermove", function (e) {
      var r = el.getBoundingClientRect();
      var x = (e.clientX - r.left - r.width / 2) * strength;
      var y = (e.clientY - r.top - r.height / 2) * strength;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function () {
        el.style.transform = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0)";
      });
    });
    on(el, "pointerleave", function () {
      cancelAnimationFrame(raf);
      el.style.transform = "";
    });
  }

  /* ---------- 2. Cursor Spotlight ---------- */
  function bindSpotlight(el) {
    if (reduced || !finePointer) return;
    var raf = 0;
    on(el, "pointermove", function (e) {
      var r = el.getBoundingClientRect();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function () {
        el.style.setProperty("--um-x", (e.clientX - r.left) + "px");
        el.style.setProperty("--um-y", (e.clientY - r.top) + "px");
        el.classList.add("um-spot-on");
      });
    });
    on(el, "pointerleave", function () { el.classList.remove("um-spot-on"); });
  }

  /* ---------- 3. Tilt Card ---------- */
  function bindTilt(el) {
    if (reduced || !finePointer) return;
    var max = num(el.getAttribute("data-um-tilt"), 8);
    var raf = 0;
    on(el, "pointermove", function (e) {
      var r = el.getBoundingClientRect();
      var px = (e.clientX - r.left) / r.width;
      var py = (e.clientY - r.top) / r.height;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(function () {
        el.style.transform = "perspective(900px) rotateX(" + ((0.5 - py) * max).toFixed(2) +
          "deg) rotateY(" + ((px - 0.5) * max).toFixed(2) + "deg)";
        el.style.setProperty("--um-gx", (px * 100).toFixed(1) + "%");
        el.style.setProperty("--um-gy", (py * 100).toFixed(1) + "%");
        el.classList.add("um-tilting");
      });
    });
    on(el, "pointerleave", function () {
      cancelAnimationFrame(raf);
      el.style.transform = "";
      el.classList.remove("um-tilting");
    });
  }

  /* ---------- 4. Scroll Reveal ---------- */
  var revealObserver = null;
  if (!reduced && "IntersectionObserver" in window) {
    revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add("um-in");
          revealObserver.unobserve(entry.target);
        }
      });
    }, { threshold: opts.revealThreshold || 0.12, rootMargin: "0px 0px -6% 0px" });
    cleanups.push(function () { revealObserver.disconnect(); });
  }
  function bindReveal(el) {
    var parent = el.parentElement && el.parentElement.closest("[data-um-stagger]");
    if (parent && !el.hasAttribute("data-um-delay")) {
      var step = num(parent.getAttribute("data-um-stagger"), 80);
      var siblings = parent.querySelectorAll("[data-um-reveal]");
      var idx = Array.prototype.indexOf.call(siblings, el);
      el.style.transitionDelay = Math.min(idx * step, 600) + "ms";
    } else if (el.hasAttribute("data-um-delay")) {
      el.style.transitionDelay = num(el.getAttribute("data-um-delay"), 0) + "ms";
    }
    if (!revealObserver) { el.classList.add("um-in"); return; }
    revealObserver.observe(el);
  }

  /* ---------- 5. Sticky Nav ---------- */
  var navs = [];
  function bindStickyNav(el) {
    navs.push({ el: el, hide: el.getAttribute("data-um-sticky-nav") === "hide" });
    html.classList.add("um-has-nav");
    var measure = function () { html.style.setProperty("--um-nav-h", el.offsetHeight + "px"); };
    measure();
    if ("ResizeObserver" in window) {
      var ro = new ResizeObserver(measure);
      ro.observe(el);
      cleanups.push(function () { ro.disconnect(); });
    }
  }

  /* ---------- 6. Hover Feedback (élévation + onde au clic) ---------- */
  function bindHover(el) {
    on(el, "pointerdown", function (e) {
      if (reduced) return;
      var r = el.getBoundingClientRect();
      var size = Math.max(r.width, r.height) * 2;
      var dot = document.createElement("span");
      dot.className = "um-ripple";
      dot.setAttribute("aria-hidden", "true");
      dot.style.width = dot.style.height = size + "px";
      dot.style.left = (e.clientX - r.left - size / 2) + "px";
      dot.style.top = (e.clientY - r.top - size / 2) + "px";
      el.appendChild(dot);
      setTimeout(function () { if (dot.parentNode) dot.parentNode.removeChild(dot); }, 650);
    });
  }

  /* ---------- 7. Dropdown Menu (accessible) ---------- */
  var openDropdowns = [];
  function closeDropdown(dd, focusTrigger) {
    dd.classList.remove("um-open");
    var t = dd.querySelector("[data-um-dropdown-trigger]");
    if (t) {
      t.setAttribute("aria-expanded", "false");
      if (focusTrigger) t.focus();
    }
    openDropdowns = openDropdowns.filter(function (d) { return d !== dd; });
  }
  function openDropdown(dd) {
    openDropdowns.slice().forEach(function (d) { if (d !== dd) closeDropdown(d, false); });
    dd.classList.add("um-open");
    var t = dd.querySelector("[data-um-dropdown-trigger]");
    if (t) t.setAttribute("aria-expanded", "true");
    if (openDropdowns.indexOf(dd) < 0) openDropdowns.push(dd);
  }
  function menuItems(menu) {
    return Array.prototype.slice.call(menu.querySelectorAll("a[href],button:not([disabled]),[role=menuitem]"));
  }
  function bindDropdown(dd) {
    var trigger = dd.querySelector("[data-um-dropdown-trigger]");
    var menu = dd.querySelector("[data-um-dropdown-menu]");
    if (!trigger || !menu) return;
    if (!menu.id) menu.id = "um-menu-" + Math.random().toString(36).slice(2, 8);
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-expanded", "false");
    trigger.setAttribute("aria-controls", menu.id);
    var hoverTimer = 0;
    var hoverMode = finePointer && dd.getAttribute("data-um-dropdown") === "hover";
    on(trigger, "click", function (e) {
      e.preventDefault();
      // En mode survol, la souris a déjà ouvert le menu : son clic ne doit pas le refermer.
      // Le clavier (detail === 0) bascule toujours.
      if (hoverMode && e.detail > 0) { openDropdown(dd); return; }
      if (dd.classList.contains("um-open")) closeDropdown(dd, false); else openDropdown(dd);
    });
    on(trigger, "keydown", function (e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        openDropdown(dd);
        var items = menuItems(menu);
        if (items[0]) items[0].focus();
      }
    });
    on(menu, "keydown", function (e) {
      var items = menuItems(menu);
      var i = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown") { e.preventDefault(); (items[i + 1] || items[0]).focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
      else if (e.key === "Tab") { closeDropdown(dd, false); }
    });
    if (hoverMode) {
      on(dd, "pointerenter", function () { clearTimeout(hoverTimer); openDropdown(dd); });
      on(dd, "pointerleave", function () {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(function () { closeDropdown(dd, false); }, 180);
      });
    }
  }
  on(document, "click", function (e) {
    openDropdowns.slice().forEach(function (dd) { if (!dd.contains(e.target)) closeDropdown(dd, false); });
  });
  on(document, "keydown", function (e) {
    if (e.key === "Escape" && openDropdowns.length) closeDropdown(openDropdowns[openDropdowns.length - 1], true);
  });

  /* ---------- Liaison des éléments (présents et futurs) ---------- */
  var binders = [
    ["[data-um-magnetic]", bindMagnetic],
    ["[data-um-spotlight]", bindSpotlight],
    ["[data-um-tilt]", bindTilt],
    ["[data-um-reveal]", bindReveal],
    ["[data-um-sticky-nav]", bindStickyNav],
    ["[data-um-hover]", bindHover],
    ["[data-um-dropdown]", bindDropdown]
  ];
  // Un WeakSet par effet et par instance : un démontage/remontage (React StrictMode) relie à nouveau.
  var seen = binders.map(function () { return new WeakSet(); });
  function scan(scope) {
    binders.forEach(function (b, i) {
      var list = [];
      if (scope.nodeType === 1 && scope.matches(b[0])) list.push(scope);
      if (scope.querySelectorAll) list = list.concat(Array.prototype.slice.call(scope.querySelectorAll(b[0])));
      list.forEach(function (el) {
        if (seen[i].has(el)) return;
        seen[i].add(el);
        b[1](el);
      });
    });
  }
  scan(root);
  if ("MutationObserver" in window) {
    var mo = new MutationObserver(function (records) {
      records.forEach(function (r) {
        r.addedNodes.forEach(function (n) { if (n.nodeType === 1) scan(n); });
      });
    });
    mo.observe(root === document ? document.body : root, { childList: true, subtree: true });
    cleanups.push(function () { mo.disconnect(); });
  }

  /* ---------- 8. Custom Cursor ---------- */
  var cursorEls = [];
  if (opts.cursor && finePointer && !reduced) {
    var dot = document.createElement("div");
    var ring = document.createElement("div");
    dot.className = "um-cursor-dot";
    ring.className = "um-cursor-ring";
    dot.setAttribute("aria-hidden", "true");
    ring.setAttribute("aria-hidden", "true");
    document.body.appendChild(ring);
    document.body.appendChild(dot);
    cursorEls.push(dot, ring);
    html.classList.add("um-cursor-on");
    var mx = -100, my = -100, rx = -100, ry = -100, crf = 0;
    var loop = function () {
      rx += (mx - rx) * 0.2;
      ry += (my - ry) * 0.2;
      ring.style.transform = "translate3d(" + rx + "px," + ry + "px,0)";
      crf = requestAnimationFrame(loop);
    };
    crf = requestAnimationFrame(loop);
    cleanups.push(function () { cancelAnimationFrame(crf); });
    on(document, "pointermove", function (e) {
      if (e.pointerType && e.pointerType !== "mouse") return;
      mx = e.clientX; my = e.clientY;
      dot.style.transform = "translate3d(" + mx + "px," + my + "px,0)";
      var t = e.target;
      var text = t && t.closest && t.closest("input,textarea,select,[contenteditable=''],[contenteditable=true]");
      var hot = t && t.closest && t.closest("a,button,[role=button],label,summary,[data-um-magnetic],[data-um-cursor-hover]");
      html.classList.toggle("um-cursor-text", !!text);
      ring.classList.toggle("um-cursor-hot", !!hot && !text);
    }, { passive: true });
    on(document, "pointerdown", function () { ring.classList.add("um-cursor-down"); });
    on(document, "pointerup", function () { ring.classList.remove("um-cursor-down"); });
    on(document.documentElement, "pointerleave", function () { html.classList.add("um-cursor-out"); });
    on(document.documentElement, "pointerenter", function () { html.classList.remove("um-cursor-out"); });
  }

  /* ---------- 9. Smooth Scrolling ---------- */
  if (opts.smoothScroll !== false && !reduced) {
    html.classList.add("um-smooth");
    on(document, "click", function (e) {
      var a = e.target && e.target.closest && e.target.closest("a[href^='#']");
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
      var id = a.getAttribute("href").slice(1);
      if (!id) return;
      var target = document.getElementById(decodeURIComponent(id));
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      if (history.pushState) history.pushState(null, "", "#" + id);
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
    });
  }

  /* ---------- 10. Back-to-Top ---------- */
  var btt = null;
  if (opts.backToTop !== false && opts.backToTop) {
    var conf = opts.backToTop;
    btt = document.createElement("button");
    btt.type = "button";
    btt.className = "um-btt";
    btt.setAttribute("aria-label", conf.label || "Back to top");
    btt.setAttribute("title", conf.label || "Back to top");
    btt.setAttribute("data-um-hover", "");
    btt.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><circle class="um-btt-track" cx="24" cy="24" r="21"/>' +
      '<circle class="um-btt-progress" cx="24" cy="24" r="21"/><path d="M24 31V17m-7 7 7-7 7 7"/></svg>';
    document.body.appendChild(btt);
    cursorEls.push(btt);
    on(btt, "click", function () {
      window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    });
  }
  var bttThreshold = (opts.backToTop && opts.backToTop.threshold) || 600;

  /* ---------- Boucle de défilement partagée (nav + back-to-top) ---------- */
  var lastY = window.scrollY, ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      var y = window.scrollY;
      navs.forEach(function (n) {
        n.el.classList.toggle("um-scrolled", y > 8);
        if (n.hide) n.el.classList.toggle("um-nav-hidden", y > lastY && y > n.el.offsetHeight * 2);
      });
      if (btt) {
        var max = document.documentElement.scrollHeight - window.innerHeight;
        btt.classList.toggle("um-btt-show", y > bttThreshold);
        btt.style.setProperty("--um-progress", max > 0 ? (y / max).toFixed(3) : "0");
      }
      lastY = y;
      ticking = false;
    });
  }
  on(window, "scroll", onScroll, { passive: true });
  onScroll();

  return function destroy() {
    cleanups.forEach(function (fn) { fn(); });
    cursorEls.forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); });
    html.classList.remove("um-ready", "um-reduced", "um-cursor-on", "um-cursor-text", "um-cursor-out", "um-smooth", "um-has-nav");
  };
}
`;

const THEME = ':root{--um-accent:var(--g);--um-accent-contrast:#fff;--um-cursor:var(--g);--um-spotlight:rgba(14,122,98,.09);--um-spotlight-size:360px}';

export interface MotionOptions {
  /** Curseur personnalisé (souris uniquement). Désactivé sur la page de paiement. */
  cursor?: boolean;
  /** Libellé du bouton retour en haut. */
  backToTop?: string;
}

/** À passer en troisième argument de page() : styles et script du kit, puis son initialisation. */
export function motionHead(opts: MotionOptions = {}): Safe {
  const init = JSON.stringify({ cursor: opts.cursor ?? true, backToTop: { label: opts.backToTop ?? 'Revenir en haut de la page' } }).replace(/</g, '\\u003c');
  return raw(
    '<style>' + UI_MOTION_CSS + THEME + '</style>' +
      '<script type="module">' + UI_MOTION_JS + '\ninitUIMotion(' + init + ');</script>',
  );
}
