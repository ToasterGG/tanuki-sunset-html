/*
 * Tanuki Sunset - on-screen touch controls.
 *
 * Two pads (steering, throttle) laid over the canvas. Each pad can be dragged
 * anywhere and resized from its corner; the layout is remembered in
 * localStorage. Buttons drive the game by dispatching synthetic KeyboardEvents,
 * which is exactly what the Unity runtime listens for - no engine hooks needed.
 *
 * Colours follow the game's own dark splashes and the warm sunset accent used
 * by the rest of this page (#231F20 background, #f2b880 highlight).
 */
(function () {
  "use strict";
  if (window.__tanukiTouch) return;
  window.__tanukiTouch = true;

  var STORE = "tanuki.touch.v1";
  var MIN_U = 42; // smallest usable button, px
  var MAX_U = 132;

  var CSS = [
    "#tp-layer{position:fixed;inset:0;pointer-events:none;z-index:2147483000;",
    "  font-family:ui-rounded,'SF Pro Rounded',system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}",
    ".tp{position:absolute;pointer-events:auto;touch-action:none;user-select:none;-webkit-user-select:none;",
    "  -webkit-tap-highlight-color:transparent;padding:10px;border-radius:22px;",
    "  background:linear-gradient(158deg,rgba(46,36,34,.93),rgba(28,23,24,.90));",
    "  border:1px solid rgba(242,184,128,.34);",
    "  box-shadow:0 12px 34px rgba(0,0,0,.62),inset 0 1px 0 rgba(255,223,190,.10);",
    "  -webkit-backdrop-filter:blur(9px);backdrop-filter:blur(9px)}",
    ".tp.dragging{border-color:rgba(255,196,140,.85);box-shadow:0 16px 40px rgba(0,0,0,.7),0 0 0 1px rgba(255,196,140,.35)}",
    ".tp-grid{display:grid;gap:8px}",
    ".tp-row .tp-grid{grid-auto-flow:column}",
    ".tp-col .tp-grid{grid-auto-flow:row}",
    ".tp-btn{width:var(--u,64px);height:var(--u,64px);border-radius:17px;border:1px solid rgba(242,184,128,.40);",
    "  display:grid;place-items:center;cursor:pointer;padding:0;",
    "  color:#f8ddbf;background:linear-gradient(180deg,rgba(242,184,128,.22),rgba(242,184,128,.07));",
    "  box-shadow:0 3px 0 rgba(0,0,0,.42),inset 0 1px 0 rgba(255,240,225,.12);",
    "  transition:transform .06s ease,background .09s ease,border-color .09s ease}",
    ".tp-btn svg{width:52%;height:52%;display:block;fill:currentColor;pointer-events:none}",
    ".tp-btn.on{background:linear-gradient(180deg,rgba(255,160,86,.62),rgba(226,106,52,.44));",
    "  border-color:rgba(255,206,158,.9);color:#fff3e6;transform:translateY(2px);",
    "  box-shadow:0 1px 0 rgba(0,0,0,.45),inset 0 2px 8px rgba(120,45,10,.35)}",
    ".tp-grip{position:absolute;right:-2px;bottom:-2px;width:30px;height:30px;cursor:nwse-resize;",
    "  touch-action:none;opacity:.55}",
    ".tp-grip::after{content:'';position:absolute;right:6px;bottom:6px;width:13px;height:13px;",
    "  border-right:2px solid #f2b880;border-bottom:2px solid #f2b880;border-radius:0 0 4px 0}",
    ".tp-handle{position:absolute;left:10px;top:-11px;height:15px;width:34px;cursor:grab;opacity:.5;",
    "  border-radius:8px;background:repeating-linear-gradient(90deg,#f2b880 0 3px,transparent 3px 7px);",
    "  background-size:14px 2px;background-repeat:repeat-x;background-position:center}",
    ".tp.dragging .tp-handle{cursor:grabbing;opacity:.9}",
    "#tp-toggle{font:inherit;color:#e8e2db;background:#37312f;border:1px solid #4a4340;border-radius:5px;",
    "  padding:5px 12px;cursor:pointer;margin-left:8px}",
    "#tp-toggle[aria-pressed=true]{background:linear-gradient(180deg,#a8622f,#7d4520);",
    "  border-color:#e0a06a;color:#fff3e6}",
    "#tp-toggle:hover{filter:brightness(1.12)}",
    "@media (max-width:560px){#tp-toggle{padding:5px 9px}}"
  ].join("\n");

  var ARROW = {
    left: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 4.5 8 12l7.5 7.5 1.9-1.9L11.8 12l5.6-5.6z"/></svg>',
    right: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 4.5 16 12l-7.5 7.5-1.9-1.9L12.2 12 6.6 6.4z"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 15.5 12 8l7.5 7.5-1.9 1.9L12 11.8l-5.6 5.6z"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 8.5 12 16l7.5-7.5-1.9-1.9L12 12.2 6.6 6.6z"/></svg>'
  };

  var KEYS = {
    left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    accel: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    brake: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 }
  };

  /* Unity's key handler reads e.key/e.code and the legacy keyCode/which/charCode
     fields. The KeyboardEvent constructor ignores those legacy fields, so they
     are redefined onto the instance before dispatch. */
  function synth(type, name) {
    var d = KEYS[name];
    var ev;
    try {
      ev = new KeyboardEvent(type, {
        key: d.key,
        code: d.code,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
    } catch (e) {
      ev = document.createEvent("Event");
      ev.initEvent(type, true, true);
      ev.key = d.key;
      ev.code = d.code;
    }
    try {
      Object.defineProperty(ev, "keyCode", { get: function () { return d.keyCode; } });
      Object.defineProperty(ev, "which", { get: function () { return d.keyCode; } });
      Object.defineProperty(ev, "charCode", { get: function () { return 0; } });
    } catch (e) {
      /* already non-configurable in some engines - the key/code pair still works */
    }
    /* dispatched on document with bubbles:true, so it reaches listeners on
       document *and* window (window is the last node in the propagation path) */
    document.dispatchEvent(ev);
    return ev;
  }

  function ok(sel) {
    return document.querySelector(sel);
  }

  /* ---------------------------------------------------------------- build --- */
  function buildPad(spec) {
    var pad = document.createElement("div");
    pad.className = "tp tp-" + (spec.layout === "row" ? "row" : "col");
    pad.setAttribute("role", "group");
    pad.setAttribute("aria-label", spec.label);
    pad.setAttribute("data-pad", spec.id);

    var handle = document.createElement("div");
    handle.className = "tp-handle";
    handle.setAttribute("aria-hidden", "true");
    pad.appendChild(handle);

    var grid = document.createElement("div");
    grid.className = "tp-grid";
    spec.buttons.forEach(function (b) {
      var el = document.createElement("button");
      el.type = "button";
      el.className = "tp-btn";
      el.setAttribute("data-key", b.name);
      el.setAttribute("aria-label", b.label);
      el.innerHTML = ARROW[b.icon];
      grid.appendChild(el);
    });
    pad.appendChild(grid);

    var grip = document.createElement("div");
    grip.className = "tp-grip";
    grip.setAttribute("aria-hidden", "true");
    pad.appendChild(grip);

    return pad;
  }

  function layout(pad, st) {
    if (pad.style && pad.style.setProperty) pad.style.setProperty("--u", st.u + "px");
    var w = pad.offsetWidth || 0;
    var h = pad.offsetHeight || 0;
    var vw = window.innerWidth || 0;
    var vh = window.innerHeight || 0;
    st.x = Math.max(4, Math.min(st.x, Math.max(4, vw - w - 4)));
    st.y = Math.max(4, Math.min(st.y, Math.max(4, vh - h - 4)));
    pad.style.left = st.x + "px";
    pad.style.top = st.y + "px";
  }

  function defaults() {
    var vw = window.innerWidth || 360;
    var vh = window.innerHeight || 640;
    var u = vw < 560 ? 60 : 68;
    return {
      on: true,
      a: { x: 14, y: vh - (u + 40 + 14), u: u },
      b: { x: vw - (u + 34 + 14), y: vh - (u * 2 + 48 + 14), u: u },
    };
  }

  function load() {
    try {
      var raw = localStorage.getItem(STORE);
      if (!raw) return defaults();
      var st = JSON.parse(raw);
      if (!st || !st.a || !st.b) return defaults();
      if (typeof st.a.x !== "number" || typeof st.b.x !== "number") return defaults();
      return st;
    } catch (e) {
      return defaults();
    }
  }

  function save(st) {
    try {
      localStorage.setItem(STORE, JSON.stringify(st));
    } catch (e) {
      /* private mode / quota - layout just will not persist */
    }
  }

  /* ------------------------------------------------------------- controls --- */
  function wireButton(btn) {
    var name = btn.getAttribute("data-key");
    var active = 0; // pointer id currently holding this button
    var pressed = false;

    function down(e) {
      if (active) return;
      active = (e.pointerId === undefined ? 1 : e.pointerId) || 1;
      e.preventDefault();
      e.stopPropagation();
      pressed = true;
      btn.classList.add("on");
      try {
        if (btn.setPointerCapture && e.pointerId !== undefined) btn.setPointerCapture(e.pointerId);
      } catch (err) {
        /* capture is best-effort */
      }
      synth("keydown", name);
      if (navigator.vibrate) {
        try {
          navigator.vibrate(8);
        } catch (err) {}
      }
    }

    function up(e) {
      if (!pressed) return;
      if (e && e.pointerId !== undefined && active !== e.pointerId) return;
      e && e.preventDefault && e.preventDefault();
      pressed = false;
      active = 0;
      btn.classList.remove("on");
      synth("keyup", name);
    }

    if (window.PointerEvent) {
      btn.addEventListener("pointerdown", down);
      btn.addEventListener("pointerup", up);
      btn.addEventListener("pointercancel", up);
      btn.addEventListener("lostpointercapture", up);
    } else {
      btn.addEventListener("touchstart", down, { passive: false });
      btn.addEventListener("touchend", up, { passive: false });
      btn.addEventListener("touchcancel", up, { passive: false });
      btn.addEventListener("mousedown", down);
      btn.addEventListener("mouseup", up);
      btn.addEventListener("mouseleave", up);
    }
    /* a button that vanishes mid-press (layout change) must not jam a key on */
    window.addEventListener("blur", function () {
      if (pressed) up();
    });
  }

  function wireDrag(pad, st, persist) {
    var dragging = false;
    var id = null;
    var ox = 0;
    var oy = 0;
    var sx = 0;
    var sy = 0;

    function start(e) {
      /* ignore presses on a button: those are game input */
      if (e.target && e.target.closest && e.target.closest(".tp-btn")) return;
      if (e.target && e.target.closest && e.target.closest(".tp-grip")) return;
      dragging = true;
      id = e.pointerId === undefined ? 1 : e.pointerId;
      ox = e.clientX;
      oy = e.clientY;
      sx = st.x;
      sy = st.y;
      pad.classList.add("dragging");
      e.preventDefault();
      try {
        pad.setPointerCapture(id);
      } catch (err) {}
    }

    function move(e) {
      if (!dragging || (e.pointerId !== undefined && id !== e.pointerId)) return;
      st.x = sx + (e.clientX - ox);
      st.y = sy + (e.clientY - oy);
      layout(pad, st);
      e.preventDefault();
    }

    function end(e) {
      if (!dragging) return;
      dragging = false;
      pad.classList.remove("dragging");
      persist();
      e && e.preventDefault && e.preventDefault();
    }

    if (window.PointerEvent) {
      pad.addEventListener("pointerdown", start);
      pad.addEventListener("pointermove", move);
      pad.addEventListener("pointerup", end);
      pad.addEventListener("pointercancel", end);
    } else {
      pad.addEventListener("touchstart", start, { passive: false });
      pad.addEventListener("touchmove", move, { passive: false });
      pad.addEventListener("touchend", end, { passive: false });
    }

    /* corner grip resizes the buttons (absent only in minimal DOMs) */
    var grip = pad.querySelector ? pad.querySelector(".tp-grip") : null;
    if (!grip) return;
    var sizing = false;
    var gx = 0;
    var gu = 0;

    function gstart(e) {
      sizing = true;
      gx = e.clientX;
      gu = st.u;
      e.preventDefault();
      e.stopPropagation();
      try {
        grip.setPointerCapture(e.pointerId === undefined ? 1 : e.pointerId);
      } catch (err) {}
    }
    function gmove(e) {
      if (!sizing) return;
      var next = Math.round(gu + (e.clientX - gx) * 0.55);
      st.u = Math.max(MIN_U, Math.min(MAX_U, next));
      layout(pad, st);
      e.preventDefault();
      e.stopPropagation();
    }
    function gend(e) {
      if (!sizing) return;
      sizing = false;
      persist();
      e && e.preventDefault && e.preventDefault();
      e && e.stopPropagation && e.stopPropagation();
    }

    if (window.PointerEvent) {
      grip.addEventListener("pointerdown", gstart);
      grip.addEventListener("pointermove", gmove);
      grip.addEventListener("pointerup", gend);
      grip.addEventListener("pointercancel", gend);
    } else {
      grip.addEventListener("touchstart", gstart, { passive: false });
      grip.addEventListener("touchmove", gmove, { passive: false });
      grip.addEventListener("touchend", gend, { passive: false });
    }
  }

  /* ----------------------------------------------------------------- boot --- */
  function boot() {
    var style = document.createElement("style");
    style.id = "tp-style";
    style.textContent = CSS;
    (document.head || document.documentElement || document.body).appendChild(style);

    var layer = document.createElement("div");
    layer.id = "tp-layer";
    document.body.appendChild(layer);

    var st = load();

    var padA = buildPad({
      id: "a",
      layout: "row",
      label: "Steering",
      buttons: [
        { name: "left", icon: "left", label: "Steer left" },
        { name: "right", icon: "right", label: "Steer right" },
      ],
    });
    var padB = buildPad({
      id: "b",
      layout: "col",
      label: "Throttle",
      buttons: [
        { name: "accel", icon: "up", label: "Accelerate" },
        { name: "brake", icon: "down", label: "Brake" },
      ],
    });
    layer.appendChild(padA);
    layer.appendChild(padB);

    function persist() {
      save(st);
    }

    [padA, padB].forEach(function (pad) {
      var key = pad.getAttribute("data-pad");
      wireDrag(pad, st[key], persist);
      pad.querySelectorAll(".tp-btn").forEach(wireButton);
    });

    /* first layout needs the pads in the DOM to have measurable size */
    layout(padA, st.a);
    layout(padB, st.b);

    function apply() {
      layout(padA, st.a);
      layout(padB, st.b);
      layer.style.display = st.on ? "" : "none";
      if (toggle) toggle.setAttribute("aria-pressed", st.on ? "true" : "false");
    }

    /* toggle lives next to Fullscreen in the existing bar */
    var toggle = null;
    var bar = ok("#bar");
    if (bar) {
      toggle = document.createElement("button");
      toggle.id = "tp-toggle";
      toggle.type = "button";
      toggle.title = "Show or hide the on-screen touch controls";
      toggle.setAttribute("aria-pressed", st.on ? "true" : "false");
      toggle.textContent = "Touch controls";
      toggle.addEventListener("click", function () {
        st.on = !st.on;
        save(st);
        apply();
      });
      var fs = ok("#fs");
      if (fs && fs.nextSibling) bar.insertBefore(toggle, fs.nextSibling);
      else bar.appendChild(toggle);
    }

    apply();

    window.addEventListener("resize", apply);
    window.addEventListener("orientationchange", function () {
      setTimeout(apply, 120);
    });

    window.__tanukiTouchApi = {
      get state() {
        return st;
      },
      apply: apply,
      /* back to a sensible starting layout on this screen */
      reset: function () {
        var d = defaults();
        st.a.x = d.a.x;
        st.a.y = d.a.y;
        st.a.u = d.a.u;
        st.b.x = d.b.x;
        st.b.y = d.b.y;
        st.b.u = d.b.u;
        st.on = d.on;
        save(st);
        apply();
      },
    };
  }

  /* An inline <script> at the end of <body> runs with the DOM already built,
     so boot immediately; only defer when the document is genuinely still
     loading. readyState may be absent in minimal DOM implementations. */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
