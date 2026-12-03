/*
 * Touch-control test.
 *
 * Loads the built single file in jsdom (a real HTML parser + DOM) and drives
 * the on-screen pads the way a finger would, asserting that each button emits
 * the keyboard events Unity's runtime listens for, and that pads can be moved,
 * resized and persist their layout.
 *
 * usage: node tools/test/touch.js     (needs jsdom; skipped when unavailable)
 */
"use strict";
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../..");
const HTML = path.join(ROOT, "tanuki-sunset.html");

let JSDOM;
let VirtualConsole;
try {
  ({ JSDOM, VirtualConsole } = require(process.env.JSDOM_PATH || "jsdom"));
} catch (e) {
  console.log("jsdom not installed - skipping touch test (npm i jsdom)");
  process.exit(0);
}

const fails = [];
const ok = (cond, msg) => {
  console.log((cond ? "  ok   " : "  FAIL ") + msg);
  if (!cond) fails.push(msg);
};

const dom = new JSDOM(fs.readFileSync(HTML, "utf8"), {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  virtualConsole: new VirtualConsole(),
  url: "https://example.test/tanuki-sunset.html",
});
const w = dom.window;
const d = w.document;

setTimeout(() => {
  console.log("layout");
  ok(!!d.getElementById("tp-layer"), "control layer exists");
  ok(d.querySelectorAll(".tp").length === 2, "two pads");
  ok(d.querySelectorAll(".tp-btn").length === 4, "four buttons");
  ok(!!d.getElementById("tp-toggle"), "toggle sits in the bar");

  /* record what the page emits, the way Unity's runtime would see it */
  const seen = [];
  const watch = (target, tag) =>
    ["keydown", "keyup"].forEach((t) =>
      target.addEventListener(t, (e) => seen.push([t, tag, e.key, e.keyCode, e.code]))
    );
  watch(d, "document");
  watch(w, "window");

  console.log("buttons emit keys Unity understands");
  const expect = {
    left: ["ArrowLeft", 37],
    right: ["ArrowRight", 39],
    accel: ["ArrowUp", 38],
    brake: ["ArrowDown", 40],
  };
  for (const [name, [key, keyCode]] of Object.entries(expect)) {
    seen.length = 0;
    const btn = d.querySelector('.tp-btn[data-key="' + name + '"]');
    btn.dispatchEvent(new w.PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
    const downOk =
      seen.length === 2 &&
      seen.every((s) => s[0] === "keydown" && s[2] === key && s[3] === keyCode) &&
      seen.some((s) => s[1] === "document") &&
      seen.some((s) => s[1] === "window");
    ok(downOk, name + " -> keydown " + key + "/" + keyCode + " on document and window");
    ok(btn.className.indexOf("on") !== -1, name + " shows pressed state");

    seen.length = 0;
    btn.dispatchEvent(new w.PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
    ok(
      seen.some((s) => s[0] === "keyup" && s[2] === key && s[1] === "document"),
      name + " -> keyup " + key
    );
    ok(btn.className.indexOf("on") === -1, name + " clears pressed state");
  }

  console.log("pads move and resize");
  const api = w.__tanukiTouchApi;
  const padA = d.querySelector('.tp[data-pad="a"]');
  const startX = api.state.a.x;
  padA.dispatchEvent(new w.PointerEvent("pointerdown", { bubbles: true, pointerId: 7, clientX: 100, clientY: 100 }));
  padA.dispatchEvent(new w.PointerEvent("pointermove", { bubbles: true, pointerId: 7, clientX: 180, clientY: 60 }));
  padA.dispatchEvent(new w.PointerEvent("pointerup", { bubbles: true, pointerId: 7 }));
  ok(api.state.a.x === startX + 80, "drag moves the pad by the pointer delta");

  const grip = padA.querySelector(".tp-grip");
  const startU = api.state.a.u;
  grip.dispatchEvent(new w.PointerEvent("pointerdown", { bubbles: true, pointerId: 9, clientX: 0 }));
  grip.dispatchEvent(new w.PointerEvent("pointermove", { bubbles: true, pointerId: 9, clientX: 40 }));
  grip.dispatchEvent(new w.PointerEvent("pointerup", { bubbles: true, pointerId: 9 }));
  ok(api.state.a.u > startU, "grip resizes the buttons (" + startU + " -> " + api.state.a.u + ")");

  console.log("layout persists");
  const saved = JSON.parse(w.localStorage.getItem("tanuki.touch.v1") || "{}");
  ok(saved.a && saved.a.x === api.state.a.x, "position written to localStorage");
  ok(saved.a.u === api.state.a.u, "size written to localStorage");

  console.log("toggle hides and restores");
  const t = d.getElementById("tp-toggle");
  const layer = d.getElementById("tp-layer");
  t.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  ok(layer.style.display === "none", "toggle hides the pads");
  t.dispatchEvent(new w.MouseEvent("click", { bubbles: true }));
  ok(layer.style.display !== "none", "toggle restores the pads");

  console.log("reset returns to a sane layout");
  api.reset();
  ok(api.state.a.u >= 42 && api.state.a.u <= 132, "reset keeps the unit in range");
  ok(api.state.a.x >= 0, "reset places the pad on screen");

  console.log();
  if (fails.length) {
    console.log("TOUCH TEST FAILED (" + fails.length + ")");
    fails.forEach((f) => console.log("  - " + f));
    process.exit(1);
  }
  console.log("TOUCH TEST PASSED (buttons emit Unity key events, pads move/resize/persist)");
  process.exit(0);
}, 3500);
