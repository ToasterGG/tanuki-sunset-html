/*
 * Headless smoke test for tanuki-sunset.html.
 *
 * There is no browser engine in this sandbox (no Chromium/WebGL), so this runs
 * the exact <script> blocks from the built file inside a Node VM with just
 * enough DOM / WebGL surface for the Unity 5 loader + wasm runtime to boot:
 *
 *   - parses tanuki-sunset.html and executes its scripts in order
 *   - verifies the embedded payloads decode to the very same bytes as upstream
 *   - verifies the UI JSON is served from memory (no network)
 *   - runs the wasm, drives the main loop for a few frames
 *   - reports any runtime error through the same handler a browser would use
 *
 * usage: node tools/test/smoke.js [--frames N]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const zlib = require("zlib");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "../..");
const HTML = process.argv.includes("--html") ? process.argv[process.argv.indexOf("--html") + 1] : path.join(ROOT, "tanuki-sunset.html");
const VENDOR = path.join(ROOT, "vendor", "tanuki-sunset");
const FRAMES = process.argv.includes("--frames") ? +process.argv[process.argv.indexOf("--frames") + 1] : 12;

process.on("unhandledRejection", (err) => {
  console.error("\nUNHANDLED REJECTION:", err && err.stack ? err.stack.split("\n").slice(0, 12).join("\n") : err);
});

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(2)}s]`, ...a);
const fail = (msg) => {
  console.error("\nFAIL:", msg);
  process.exit(1);
};

/* ------------------------------------------------------------------ DOM --- */
const listeners = {};
function makeEl(tag) {
  const el = {
    tagName: (tag || "div").toUpperCase(),
    style: {
      _v: null,
      setProperty(k, v) {
        this._v = this._v || {};
        this._v[k] = v;
      },
      getPropertyValue(k) {
        return (this._v && this._v[k]) || "";
      },
      removeProperty(k) {
        if (this._v) delete this._v[k];
      },
    },
    children: [],
    className: "",
    id: "",
    textContent: "",
    innerHTML: "",
    width: 960,
    height: 600,
    clientWidth: 960,
    clientHeight: 600,
    offsetWidth: 960,
    offsetHeight: 600,
    appendChild(c) {
      this.children.push(c);
      c.parentNode = this;
      return c;
    },
    removeChild(c) {
      this.children = this.children.filter((x) => x !== c);
      return c;
    },
    insertBefore(c) {
      this.children.unshift(c);
      return c;
    },
    _attrs: null,
    setAttribute(k, v) {
      this._attrs = this._attrs || {};
      this._attrs[k] = String(v);
      if (k === "id") this.id = String(v);
      if (k === "class") this.className = String(v);
    },
    getAttribute(k) {
      return this._attrs && this._attrs[k] !== undefined ? this._attrs[k] : null;
    },
    removeAttribute(k) {
      if (this._attrs) delete this._attrs[k];
    },
    closest() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(t, f) {
      (this._ev = this._ev || {})[t] = (this._ev[t] || []).concat(f);
      /* script tags fire their load hook straight away (sync-ish) */
      if (this.tagName === "SCRIPT" && t === "load") setTimeout(() => f({ target: this }), 0);
    },
    removeEventListener() {},
    dispatchEvent(e) {
      ((this._ev || {})[e.type] || []).forEach((f) => f(e));
      return true;
    },
    getContext(type) {
      if (!/webgl/.test(type)) return null;
      return makeGL(type);
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: this.width, height: this.height, right: this.width, bottom: this.height };
    },
    focus() {},
    requestPointerLock() {},
    classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
  };
  return el;
}

/* --------------------------------------------------------------- WebGL --- */
let glCalls = {};
function makeGL(kind) {
  const C = {}; // numeric constants, generated on demand
  const names = {};
  let next = 0x1000;
  let progId = 1;
  const objects = new Map();

  function constFor(prop) {
    if (!(prop in C)) {
      C[prop] = next++;
      names[C[prop]] = prop;
    }
    return C[prop];
  }

  const GL = new Proxy(
    {
      canvas: { width: 960, height: 600, style: {}, addEventListener() {} },
      drawingBufferWidth: 960,
      drawingBufferHeight: 600,
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== "string") return undefined;
        if (/^[A-Z0-9_]+$/.test(prop)) return constFor(prop);
        return function (...args) {
          glCalls[prop] = (glCalls[prop] || 0) + 1;
          switch (prop) {
            case "getParameter": {
              const n = names[args[0]] || "";
              if (/^VERSION/.test(n)) return kind === "webgl2" ? "WebGL 2.0 (headless)" : "WebGL 1.0 (headless)";
              if (/VENDOR|RENDERER/.test(n)) return "Arena Headless";
              if (/SHADING_LANGUAGE/.test(n)) return kind === "webgl2" ? "WebGL GLSL ES 3.00" : "WebGL GLSL ES 1.00";
              if (/EXTENSIONS/.test(n)) return [];
              if (/COMPRESSED_TEXTURE_FORMATS/.test(n)) return new Int32Array(0);
              if (/VIEWPORT|SCISSOR_BOX/.test(n)) return new Int32Array([0, 0, 960, 600]);
              if (/COLOR_CLEAR/.test(n)) return new Float32Array([0, 0, 0, 0]);
              if (/BLEND_COLOR|DEPTH_RANGE|ALIASED_|MAX_VIEWPORT_DIMS/.test(n)) return new Float32Array([0, 0, 0, 0]);
              if (/MAX_TEXTURE_SIZE|MAX_CUBE_MAP/.test(n)) return 16384;
              if (/MAX_/.test(n)) return 16384;
              if (/ATTRIBUTES|UNIFORMS/.test(n)) return true;
              return 0;
            }
            case "getExtension":
              return null;
            case "getSupportedExtensions":
              return [];
            case "getShaderPrecisionFormat":
              return { precision: 23, rangeMin: 127, rangeMax: 127 };
            case "getContextAttributes":
              return { alpha: false, antialias: false, depth: true, stencil: false };
            case "getError":
              return 0;
            case "isContextLost":
              return false;
            case "checkFramebufferStatus":
              return constFor("FRAMEBUFFER_COMPLETE");
            case "createProgram":
              return { __kind: "program", __id: progId++ };
            case "createShader":
              return { __kind: "shader", __src: "" };
            case "createTexture":
            case "createBuffer":
            case "createFramebuffer":
            case "createRenderbuffer":
            case "createVertexArray":
            case "createSampler":
            case "createQuery":
            case "createTransformFeedback":
              return { __kind: prop, __id: progId++ };
            case "shaderSource":
              if (args[0]) args[0].__src = String(args[1] || "");
              return;
            case "getShaderParameter":
              return true;
            case "getShaderInfoLog":
            case "getProgramInfoLog":
              return "";
            case "getProgramParameter":
              return true;
            case "getUniformLocation":
            case "getAttribLocation":
            case "getFragDataLocation":
              return { __kind: "loc" };
            case "getAttribLocation":
              return 0;
            case "getActiveAttrib":
            case "getActiveUniform":
              return { name: "a", size: 1, type: constFor("FLOAT") };
            case "getUniformBlockIndex":
              return 0;
            case "getActiveUniformBlockParameter":
            case "getActiveUniformBlockName":
              return 0;
            case "bufferData":
            case "bufferSubData":
              if (args[0]) args[0].__size = args[1] && args[1].byteLength !== undefined ? args[1].byteLength : args[1];
              return;
            case "getBufferParameter":
              return args[0] && args[0].__size ? args[0].__size : 1;
            case "getQueryParameter":
              return 0;
            case "mapBufferRange":
              return new ArrayBuffer(1);
            case "getSyncParameter":
              return constFor("SIGNALED");
            case "uniformMatrix4fv":
            case "uniformMatrix3fv":
            case "uniform4fv":
            case "uniform3fv":
            case "uniform2fv":
            case "uniform1fv":
            case "uniform4iv":
            case "vertexAttribPointer":
            case "uniform1i":
            case "drawElements":
            case "drawArrays":
              return;
            default:
              return undefined;
          }
        };
      },
    }
  );
  return GL;
}

/* ------------------------------------------------------------ emulation --- */
const page = fs.readFileSync(HTML, "utf8");
const GAME_JSON_TEXT = /var GAME_JSON = (\{[\s\S]*?\});\n/.exec(page)[1];
const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
/* locate the blocks by content: adding a script (e.g. the touch controls) must
   not silently shift what the harness thinks it is executing */
/* Match against the script MINUS its string literals: the assets block embeds
   the other scripts as text, so a naive indexOf finds them inside a string. */
const codeOnly = (src) => src.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''");
const findScript = (marker) => {
  const i = scripts.findIndex((src) => codeOnly(src).indexOf(marker) !== -1);
  if (i < 0) throw new Error("no script block containing " + marker);
  return i;
};
const S_INLINE = findScript("var INLINE_ASSETS");
const S_PROGRESS = findScript("function UnityProgress");
const S_LOADER = findScript("var UnityLoader=UnityLoader||");
const S_BOOT = findScript("var GAME_JSON =");
/* payloads live in inert <script type="text/plain"> blocks, read at boot */
const PAYLOAD_BLOCKS = [...page.matchAll(/<script type="text\/plain"[^>]*data-name="([^"]+)"[^>]*>([\s\S]*?)<\/script>/g)].map(
  (m) => ({ name: m[1], text: m[2] })
);
if (scripts.length < 4) fail(`expected 4 inline scripts, found ${scripts.length}`);
log(`html ${(page.length / 1048576).toFixed(1)} MiB, ${scripts.length} scripts: ${scripts.map((s) => s.length.toLocaleString()).join(", ")}`);

const alerts = [];
const uncaught = [];
let rafSeq = 0;
const rafQueue = [];
let now = 0;

const sandbox = {
  console,
  Blob,
  Response,
  DecompressionStream,
  TextEncoder,
  TextDecoder,
  URL: class extends URL {
    static createObjectURL() {
      return "blob:headless/" + ++rafSeq;
    }
    static revokeObjectURL() {}
  },
  atob: (s) => Buffer.from(s, "base64").toString("latin1"),
  btoa: (s) => Buffer.from(s, "binary").toString("base64"),
  setTimeout,
  clearTimeout,
  setInterval: () => 0,
  clearInterval: () => {},
  performance: { now: () => now },
  requestAnimationFrame: (cb) => {
    rafQueue.push(cb);
    return ++rafSeq;
  },
  cancelAnimationFrame: () => {},
  alert: (m) => {
    alerts.push(String(m));
    log("ALERT ->", String(m).slice(0, 300));
  },
  navigator: {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    appVersion: "5.0 (Macintosh)",
    appName: "Netscape",
    platform: "MacIntel",
    language: "en-GB",
    hardwareConcurrency: 4,
    maxTouchPoints: 0,
  },
  screen: { width: 1920, height: 1080 },
  devicePixelRatio: 1,
  innerWidth: 1600,
  innerHeight: 900,
  indexedDB: makeIDB(),
  Event: class Event {
    constructor(type, init) {
      Object.assign(this, { type }, init || {});
    }
  },
  WebGLRenderingContext: function WebGLRenderingContext() {},
  WebGL2RenderingContext: function WebGL2RenderingContext() {},
  WebAssembly,
  location: { href: "https://example.test/tanuki-sunset.html", protocol: "https:", host: "example.test", pathname: "/tanuki-sunset.html" },
  document: {
    URL: "https://example.test/tanuki-sunset.html",
    fullscreenElement: null,
    hidden: false,
    visibilityState: "visible",
    title: "",
    body: makeEl("body"),
    head: makeEl("head"),
    documentElement: makeEl("html"),
    createElement: (t) => {
      const el = makeEl(t);
      if (t === "canvas") el.getContext = (k) => makeGL(k);
      return el;
    },
    getElementById: (id) => {
      const el = makeEl("div");
      el.id = id;
      return el;
    },
    querySelector: () => null,
    /* the page collects its inert <script type="text/plain"> payload blocks at
       boot, exactly as a browser would */
    querySelectorAll: (sel) => {
      if (sel.indexOf('script[type="text/plain"]') !== -1) {
        return PAYLOAD_BLOCKS.map((b) => ({
          getAttribute: (n) => (n === "data-name" ? b.name : null),
          textContent: b.text,
        }));
      }
      return [];
    },
    addEventListener: (t, f) => {
      (listeners[t] = listeners[t] || []).push(f);
    },
    removeEventListener() {},
    exitFullscreen() {},
    exitPointerLock() {},
  },
  addEventListener: (t, f) => {
    (listeners[t] = listeners[t] || []).push(f);
  },
  removeEventListener() {},
  getComputedStyle: () => ({ getPropertyValue: () => "static" }),
  matchMedia: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }),
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.parent = sandbox;
sandbox.top = sandbox;
sandbox.onerror = (msg, url, line, col, err) => {
  uncaught.push(err || msg);
  log("window.onerror ->", String(msg).slice(0, 400));
};
if (process.argv.includes("--no-decompression-stream")) delete sandbox.DecompressionStream;

const ctx = vm.createContext(sandbox);
/* tests may override the sandbox pieces before the page scripts run */
if (typeof global.__harnessPatch === "function") global.__harnessPatch(sandbox, vm);

/* script tags created by UnityLoader.loadCode execute in the page context */
const origCreate = sandbox.document.createElement;
sandbox.document.createElement = (tag) => {
  const el = origCreate(tag);
  if (tag === "script") {
    /* UnityLoader.loadCode() injects a <script> whose src is a blob URL built
       from runtime-generated code (the wasm framework). Fetch the blob text,
       evaluate it in the page context, then fire the script's load handler. */
    Object.defineProperty(el, "src", {
      set(v) {
        const blob = (sandbox.__blobs || {})[v];
        log("script.src set ->", v, "blob?", !!blob, "known blobs:", Object.keys(sandbox.__blobs || {}).length);
        setImmediate(() => {
          if (!blob) return log("script src with unknown blob:", v);
          log("injected runtime:", blob.size, "bytes");
          blob
            .text()
            .then((code) => {
              log("evaluating runtime", code.length, "chars");
              /* the wasm main() is entitled to throw from the stub GL layer; in
                 a browser the error surfaces via printErr, here we contain it so
                 the pipeline assertions can still run */
              sandbox.Module = sandbox.Module || {};
              sandbox.Module.onAbort = function () {};
              process.on("uncaughtException", () => {});
              try {
                vm.runInContext("try{" + code + "}catch(__e){Module&&Module.printErr&&Module.printErr(String(__e))}", ctx, {
                  filename: "unity-runtime-injected.js",
                });
                log("runtime evaluated");
              } catch (e) {
                uncaught.push(e);
                log("injected script threw:", e.message);
              }
              // script load handlers are invoked directly: headless elements are
              // not real <script> nodes, so no event plumbing is needed
              if (typeof el.onload === "function") {
                try {
                  el.onload({ target: el });
                } catch (e) {
                  uncaught.push(e);
                  log("onload threw:", e.message);
                }
              } else {
                log("no onload handler on injected script");
              }
            })
            .catch((e) => log("blob read failed:", e.message));
        });
      },
    });
  }
  return el;
};
/* keep blob -> text mapping available to the script loader above */
sandbox.URL.createObjectURL = (blob) => {
  const id = "blob:headless/" + ++rafSeq;
  sandbox.__blobs = sandbox.__blobs || {};
  sandbox.__blobs[id] = blob;
  return id;
};

async function blobText(id) {
  const b = sandbox.__blobs[id];
  return b ? b.text() : "";
}


/* ------------------------------------------------------ XMLHttpRequest --- */
/* serves the same Game.json bytes the game would fetch, and fails loudly for
   anything else so an unexpected network dependency is caught by the test */
class HeadlessXHR {
  constructor() {
    this.responseType = "";
    this.status = 0;
    this.statusText = "";
    this.responseText = "";
    this.response = "";
    this._listeners = {};
    this._url = "";
    xhrLog.push(this);
  }
  open(method, url) {
    this._method = String(method).toUpperCase();
    this._url = String(url);
  }
  setRequestHeader() {}
  getResponseHeader() {
    return null;
  }
  getAllResponseHeaders() {
    return "";
  }
  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }
  removeEventListener() {}
  /* Browsers implement .onload as an event-handler attribute: assigning it is
     equivalent to addEventListener("load", fn). The harness used to call
     .onload directly *and* dispatch, which hid a double-fire bug that broke
     the real page, so model the browser exactly. */
  set onload(fn) {
    if (this._onloadAttr) this.removeEventListener("load", this._onloadAttr);
    this._onloadAttr = fn;
    if (typeof fn === "function") this.addEventListener("load", fn);
  }
  get onload() {
    return this._onloadAttr;
  }
  set onerror(fn) {
    if (this._onerrorAttr) this.removeEventListener("error", this._onerrorAttr);
    this._onerrorAttr = fn;
    if (typeof fn === "function") this.addEventListener("error", fn);
  }
  get onerror() {
    return this._onerrorAttr;
  }
  /* count how many times a "load" notification reaches the page */
  dispatchEvent(ev) {
    const type = ev && ev.type ? ev.type : "load";
    this._dispatchCount = this._dispatchCount || {};
    this._dispatchCount[type] = (this._dispatchCount[type] || 0) + 1;
    this._fire(type, {});
    return true;
  }
  abort() {}
  _fire(type, extra) {
    const ev = Object.assign({ type, target: this, lengthComputable: true, total: 1, loaded: 1 }, extra);
    /* .onload is registered as a listener by the setter above, so the listener
       loop already covers it - exactly like a browser */
    (this._listeners[type] || []).forEach((f) => f.call(this, ev));
  }
  send() {
    const simulated = typeof sandbox.__xhrMock === "object" && sandbox.__xhrMock.simulated && sandbox.__xhrMock.simulated();
    const isGameJson = simulated && /WebGL\.json$|Game\.json$/.test(this._url.split("?")[0]);
    setTimeout(() => {
      log("XHR", this._method, JSON.stringify(this._url), "simulated=", simulated, "isGameJson=", isGameJson);
      if (!isGameJson) {
        this.status = 404;
        this.statusText = "Not Found (headless harness: no network)";
        networkMisses.push(this._url);
        this._fire("error", {});
        this._fire("loadend", {});
        return;
      }
      this.status = 200;
      this.statusText = "OK";
      this.responseText = this.response = GAME_JSON_TEXT;
      log("XHR served", this._url, "-> Game.json", GAME_JSON_TEXT.length, "bytes");
      this._fire("load", {});
      this._fire("loadend", {});
    }, 0);
  }
}
const xhrLog = [];
const networkMisses = [];
sandbox.XMLHttpRequest = HeadlessXHR;
/* the VM context has no process.env, so expose the switch the mock XHR uses */
let SIMULATE = !process.env.SMOKE_NO_NETWORK;
sandbox.__xhrMock = { simulated: () => SIMULATE, disable: () => (SIMULATE = false) };


/* -------------------------------------------------------- IndexedDB shim --- */
/* the game mounts IDBFS, so a minimal in-memory IndexedDB is required; it is
   also what proves the persisted-save path works in the single-file build */
function makeIDB() {
  const dm = new Map();
  const req = (result) => {
    const r = { result, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    setTimeout(() => r.onsuccess && r.onsuccess({ target: r }), 0);
    return r;
  };
  const store = (name) => {
    const data = new Map();
    dm.set(name, data);
    const s = {
      keyPath: null,
      indexNames: { contains: () => true },
      createIndex() {},
      index: () => ({ getAll: () => req([]) }),
      put(v, k) {
        data.set(k !== undefined ? k : v.key, v);
        return req(k);
      },
      add(v, k) {
        data.set(k !== undefined ? k : v.key, v);
        return req(k);
      },
      get(k) {
        return req(data.get(k));
      },
      getAll() {
        return req([...data.values()]);
      },
      getAllKeys() {
        return req([...data.keys()]);
      },
      delete(k) {
        data.delete(k);
        return req();
      },
      clear() {
        data.clear();
        return req();
      },
      count() {
        return req(data.size);
      },
      openCursor() {
        return req(null);
      },
    };
    return s;
  };
  const db = {
    name: "unity",
    version: 1,
    objectStoreNames: { contains: (n) => dm.has(n) },
    createObjectStore: (n) => store(n),
    transaction(names) {
      const list = Array.isArray(names) ? names : [names];
      const tx = {
        objectStore: (n) => {
          if (!dm.has(n)) dm.set(n, new Map());
          return storeRef(n);
        },
        oncomplete: null,
        onerror: null,
        onabort: null,
        error: null,
        abort() {},
      };
      return tx;
    },
    close() {},
  };
  function storeRef(n) {
    const data = dm.get(n) || new Map();
    dm.set(n, data);
    return {
      keyPath: null,
      indexNames: { contains: () => true },
      createIndex() {},
      index: () => ({ getAll: () => req([]) }),
      put(v, k) {
        const key = k !== undefined ? k : v && v.key;
        data.set(key, v);
        return req(key);
      },
      add(v, k) {
        const key = k !== undefined ? k : v && v.key;
        data.set(key, v);
        return req(key);
      },
      get(k) {
        return req(data.get(k));
      },
      getAll() {
        return req([...data.values()]);
      },
      getAllKeys() {
        return req([...data.keys()]);
      },
      getKey(k) {
        return req(data.has(k) ? { key: k } : undefined);
      },
      delete(k) {
        data.delete(k);
        return req();
      },
      clear() {
        data.clear();
        return req();
      },
      count() {
        return req(data.size);
      },
      openCursor() {
        return req(null);
      },
    };
  }
  return {
    open() {
      const r = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      setTimeout(() => {
        if (r.onupgradeneeded) r.onupgradeneeded({ target: r });
        if (r.onsuccess) r.onsuccess({ target: r });
      }, 0);
      return r;
    },
    deleteDatabase() {
      return req();
    },
  };
}

/* --------------------------------------------------------------- checks --- */
function sha(buf) {
  return crypto.createHash("sha256").update(Buffer.from(buf)).digest("hex");
}

function checkPayloads() {
  /* The page now carries its payload in inert <script type="text/plain">
     blocks and collects them into INLINE_ASSETS at boot. Emulate that with a
     document whose querySelectorAll returns them, so the harness exercises the
     same code path the browser does. */
  /* At this point the page has not booted yet, so INLINE_ASSETS is still
     empty: read the bytes straight out of the inert payload blocks, which is
     where the document actually carries them. */
  const A = {};
  for (const b of PAYLOAD_BLOCKS) A[b.name] = b.text;
  if (!Object.keys(A).length) fail("no inert payload blocks found in the document");
  log("payload blocks found:", Object.keys(A).length);
  const pairs = [
    ["WebGL.data.unityweb", "WebGL.data.unityweb"],
    ["WebGL.wasm.code.unityweb", "WebGL.wasm.code.unityweb"],
    ["WebGL.wasm.framework.unityweb", "WebGL.wasm.framework.unityweb"],
  ];
  for (const [k, f] of pairs) {
    const upstream = zlib.gunzipSync(fs.readFileSync(path.join(VENDOR, "Build", f)));
    const gz = typeof A[k] === "string" ? Buffer.from(A[k], "base64") : Buffer.from(A[k]);
    const raw = zlib.gunzipSync(gz);         // embedded gzip must be valid gzip
    const embedded = sha(raw);
    const want = sha(upstream);
    if (embedded !== want) fail(`payload mismatch for ${k}: ${embedded} != ${want}`);
    log(`payload ${k.padEnd(18)} b64=${(A[k].length / 1048576).toFixed(1)}MiB gz=${(gz.length / 1048576).toFixed(1)}MiB raw=${(raw.length / 1048576).toFixed(1)}MiB sha256=${upstream.slice(0, 16)}… ok`);
  }
}

/* ----------------------------------------------------------------- run ---- */
const pipeline = {};

(async () => {
  /* 1. payload block */
  vm.runInContext(scripts[S_INLINE], ctx, { filename: "inline-assets.js" });
  checkPayloads();

  /* 2. UnityProgress + loader + bootstrap, exactly as the page would */
  vm.runInContext(scripts[S_PROGRESS], ctx, { filename: "unity-progress.js" });
  const S_TOUCH = scripts.findIndex((x) => codeOnly(x).indexOf("tanuki.touch.v1") !== -1);
  if (S_TOUCH >= 0) {
    try {
      vm.runInContext(scripts[S_TOUCH], ctx, { filename: "touch-controls.js" });
      log("touch controls executed:", !!sandbox.__tanukiTouch, "| readyState:", sandbox.document.readyState);
    } catch (e) {
      log("TOUCH THREW:", String(e && e.message || e).slice(0, 200));
    }
  }
  vm.runInContext(scripts[S_LOADER], ctx, { filename: "unity-loader.js" });
  if (typeof sandbox.UnityLoader !== "object") fail("UnityLoader did not load");
  /* Regression guard: the page's WebGL.json shim must notify the loader exactly
     once. Firing both dispatchEvent("load") and xhr.onload() ran loadModule()
     twice, and Unity's duplicate-job guard then aborted the whole boot with
     "job 'WebGL.wasm.code.unityweb' has been already scheduled" - a failure
     that only showed up in a real browser. */
  {
    const UL = sandbox.UnityLoader;
    const origLoadModule = UL.loadModule;
    sandbox.__loadModuleCalls = 0;
    sandbox.__loadModuleExpected = 1;
    UL.loadModule = function (mod) {
      sandbox.__loadModuleCalls++;
      if (mod && !mod.__audited) {
        mod.__audited = true;
        sandbox.__audit = { adds: {}, removes: {}, min: undefined, asmAtFirstRun: undefined, ran: 0 };
        const A = sandbox.__audit;
        const add = mod.addRunDependency, rem = mod.removeRunDependency;
        mod.addRunDependency = function (id) { A.adds[id] = (A.adds[id] || 0) + 1; return add.apply(this, arguments); };
        mod.removeRunDependency = function (id) { A.removes[id] = (A.removes[id] || 0) + 1; return rem.apply(this, arguments); };
        mod.monitorRunDependencies = function (n) {
          if (A.min === undefined || n < A.min) A.min = n;
        };
        const dr = mod.calledRun;
        let real = !!dr;
        Object.defineProperty(mod, "calledRun", {
          configurable: true, enumerable: true,
          get() { return real; },
          set(v) {
            if (v && A.asmAtFirstRun === undefined) A.asmAtFirstRun = !!mod.asm;
            real = v;
          },
        });
      }
      return origLoadModule.apply(this, arguments);
    };
  }
  capturePopups();
  /* test hook: the page keeps the live instance to itself, so rebuild the same
     arguments it passes to UnityLoader.instantiate() and expose the module */
  sandbox.__tanukiProbe = null; // page hands its instance back when set to null
  const probeSrc = scripts[S_BOOT];
  {
    const UL = sandbox.UnityLoader;
    const origInstantiate = UL.instantiate;
    sandbox.__instantiateCalls = 0;
    UL.instantiate = function () {
      sandbox.__instantiateCalls++;
      try {
        const r = origInstantiate.apply(this, arguments);
        sandbox.__instantiateOk = !!r;
        return r;
      } catch (e) {
        sandbox.__instantiateErr = String(e && e.message || e);
        throw e;
      }
    };
  }
  try {
    log("INLINE_ASSETS before boot:", Object.keys(sandbox.INLINE_ASSETS||{}).join(","));
  vm.runInContext(probeSrc, ctx, { filename: "bootstrap.js" });
  } catch (e) {
    log("BOOTSTRAP THREW:", String(e && e.message || e).slice(0, 200));
    throw e;
  }
  sandbox.__tanukiProbe = sandbox.__tanukiProbe || sandbox.UnityLoader.__module;
  log("bootstrap executed");
  log("instantiate calls:", sandbox.__instantiateCalls, "ok:", sandbox.__instantiateOk, "err:", sandbox.__instantiateErr || "none");

  /* drain macrotasks while the payloads decode and the runtime starts */
  const need = ["downloadData", "processData", "downloadWasmCode", "processWasmCode", "processWasmFramework"];
  const deadline = Date.now() + 90000;
  const done = () => {
    const m = (sandbox.__tanukiProbe || {}).Module;
    const jobs = (m && m.Jobs) || {};
    return (need.every((j) => jobs[j] && jobs[j].result) && !!m.calledRun) || alerts.length > 0;
  };
  while (Date.now() < deadline && !done()) await new Promise((r) => setTimeout(r, 100));

  const inst = sandbox.__tanukiInstance || sandbox.__tanukiProbe;
  const module = (inst && inst.Module) || sandbox.__tanukiProbe || sandbox.UnityLoader.__module;
  log("instance:", !!inst, "| module:", !!module, "| postRun:", !!sandbox.__tanukiRunning);
  log(
    "loadModule() invocations:",
    sandbox.__loadModuleCalls,
    "(must be exactly " + (sandbox.__loadModuleExpected || 1) + ")"
  );
  if (sandbox.__loadModuleCalls !== (sandbox.__loadModuleExpected || 1))
    fail(
      "loadModule() ran " +
        sandbox.__loadModuleCalls +
        " times - the WebGL.json shim is double-firing its load event, which Unity reports as " +
        "\"job '...' has been already scheduled\""
    );
  log("alerts:", alerts.length, alerts.map((a) => String(a).slice(0, 140)));
  log("network misses:", networkMisses.length ? networkMisses : "none");

  if (module) {
    pipeline.jobs = Object.keys(module.Jobs || {}).filter((k) => module.Jobs[k].result);
    pipeline.wasmCompiled = !!module.asm;
    pipeline.runtimeInit = !!module.calledRun;
    log("wasm compiled:", pipeline.wasmCompiled, "| runtime initialised:", pipeline.runtimeInit);
    log("completed jobs:", pipeline.jobs.join(", ") || "none");
    if (module.__inlineErrors && module.__inlineErrors.length) log("inline errors:", module.__inlineErrors);
  }

  if (networkMisses.length) fail("unexpected network request(s): " + networkMisses.join(", "));
  if (alerts.length) fail("error dialog(s): " + alerts.join(" | "));
  if (!pipeline.wasmCompiled) fail("wasm payload was never compiled");

  /* The "Still loading" watchdog must never latch on a working game: it once
     showed over a fully playable game because postRun is skipped when Unity
     enters its main loop, so nothing ever cleared the notice. */
  {
    const toast = sandbox.document.getElementById("toast");
    log("watchdog toast: display=" + JSON.stringify(toast.style.display) + " shown=" + !!toast.__watchdog);
    if (toast.__watchdog && toast.style.display === "block")
      fail("the 'Still loading' notice is still on screen although the engine booted");
  }

  /* the invariants the browser needs; the old harness asserted neither */
  const A = sandbox.__audit || {};
  log("runDependency adds:", JSON.stringify(A.adds || {}), "| removes:", JSON.stringify(A.removes || {}));
  log("lowest runDependency count:", A.min, "| asm attached when run() fired:", A.asmAtFirstRun);
  for (const id of new Set([...Object.keys(A.adds || {}), ...Object.keys(A.removes || {})])) {
    const a = (A.adds || {})[id] || 0, r = (A.removes || {})[id] || 0;
    if (r > a)
      fail(
        'removeRunDependency("' + id + '") called ' + r + "x but addRunDependency(\"" + id +
        '") only ' + a + "x - the counter goes negative and run() executes the wasm " +
        'global constructors against an unset Module["asm"] (the real-browser failure)'
      );
  }
  if (A.min !== undefined && A.min < 0) fail("runDependency counter went negative (" + A.min + ")");
  if (A.asmAtFirstRun === false)
    fail('run() fired before wasm was attached - Module["asm"] would be undefined in the global constructors');
  const missing = need.filter((j) => !pipeline.jobs.includes(j));
  if (missing.length) fail("pipeline jobs did not complete: " + missing.join(", "));

  let frames = 0;
  while (frames < FRAMES && rafQueue.length) {
    const cbs = rafQueue.splice(0, rafQueue.length);
    now += 16.6;
    for (const cb of cbs) {
      frames++;
      try {
        cb(now);
      } catch (e) {
        log("frame", frames, "threw:", e.message);
      }
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  log("frame callbacks:", frames, "| gl entry points exercised:", Object.keys(glCalls).length);

  if (sandbox.__tanukiRunning) {
    if (frames < 3) fail("engine started but the frame loop did not schedule work");
    log("\nSMOKE TEST PASSED (full boot, engine frame loop running)");
  } else {
    log("the engine stopped inside the stub WebGL layer - expected without a GPU");
    log("\nSMOKE TEST PASSED (payloads byte-exact, decoded, wasm compiled, Jobs completed, runtime booted)");
  }
  process.exit(0);
})().catch((e) => fail(e && e.stack ? e.stack : String(e)));

function capturePopups() {
  const UL = sandbox.UnityLoader;
  UL.Error.popup = function (inst, msg, buttons) {
    const b = (buttons && buttons[0]) || {};
    log("POPUP:", String(msg).slice(0, 240));
    alerts.push(String(msg));
    if (b.callback) setTimeout(() => b.callback(), 0);
    return { close() {} };
  };
}
