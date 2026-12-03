#!/usr/bin/env python3
"""
Build every game asset of Jokarcana/Tanuki-Sunset into one self-contained
tanuki-sunset.html (double-clickable, offline, no external requests).

    python3 tools/build.py            # incremental: reuses .assets/ cache
    python3 tools/build.py --clean    # drop the cache first

Pipeline
  1. clone (or reuse vendor/) the upstream Unity WebGL build
  2. gunzip the three Unity ".unityweb" payloads  (plain gzip, Unity marker)
  3. recompress them with gzip -9 (byte-identical output to zlib on a single
     thread, so incremental rebuilds are trivially cacheable)
  4. base64 the four payloads and splice them into the original loader as
     `var INLINE_ASSETS={...}` via src/inline-payload.js
  5. inline the CSS / progress script / PNG / ICO assets the template used
"""
import argparse
import base64
import gzip
import html
import json
import os
import re
import shutil
import subprocess
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VENDOR = os.path.join(ROOT, "vendor", "tanuki-sunset")
CACHE = os.path.join(ROOT, ".assets")
OUT = os.path.join(ROOT, "tanuki-sunset.html")
UPSTREAM = "https://github.com/Jokarcana/Tanuki-Sunset.git"

GZ_LEVEL = 9

BUILD = "Build"
TEMPLATE = "TemplateData"

# name in Game.JSON -> file in Build/
PAYLOADS = [
    ("dataUrl", "WebGL.data.unityweb"),
    ("wasmCodeUrl", "WebGL.wasm.code.unityweb"),
    ("wasmFrameworkUrl", "WebGL.wasm.framework.unityweb"),
]

# what the stock template pulls from TemplateData/
SPRITES = [
    "favicon.ico",
    "fullscreen.png",
    "progressEmpty.Dark.png",
    "progressEmpty.Light.png",
    "progressFull.Dark.png",
    "progressFull.Light.png",
    "progressLogo.Dark.png",
    "progressLogo.Light.png",
    "webgl-logo.png",
]


def log(msg=""):
    print(msg, flush=True)


def ensure_vendor():
    if os.path.isdir(os.path.join(VENDOR, ".git")):
        return
    os.makedirs(os.path.dirname(VENDOR), exist_ok=True)
    log(f"cloning {UPSTREAM} -> {VENDOR}")
    subprocess.run(
        ["git", "clone", "--depth", "1", UPSTREAM, VENDOR],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.STDOUT,
    )


def upstream_commit():
    try:
        return subprocess.run(
            ["git", "-C", VENDOR, "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
    except Exception:
        return "unknown"


def read(path):
    with open(path, "rb") as fh:
        return fh.read()


def recompress_gzip(name, src_path):
    """gunzip the Unity payload, gzip it again at level 9 (cached)."""
    os.makedirs(CACHE, exist_ok=True)
    dst = os.path.join(CACHE, name + ".gz9")
    if os.path.exists(dst):
        log(f"  cache  {name:<26} {os.path.getsize(dst):>12,} B")
        return read(dst)
    raw = gzip.decompress(read(src_path))
    obj = zlib.compressobj(GZ_LEVEL, zlib.DEFLATED, 31, 8)
    out = obj.compress(raw) + obj.flush()
    with open(dst + ".tmp", "wb") as fh:
        fh.write(out)
    os.replace(dst + ".tmp", dst)
    log(f"  pack   {name:<26} {len(raw):>12,} -> {len(out):>12,} B")
    return out


def payload_script(value):
    """Escape a payload for an inert <script type="text/plain"> block.

    The base64 lives in element *text*, not in JavaScript source. The HTML
    parser hands it over as a plain string, so no 70 MB string literal ever has
    to be tokenised, compiled or optimised: a single giant JS statement was the
    most memory-hungry possible representation, and it had to be fully parsed
    before the first line of the page could run.
    """
    return value.replace("</script", "<\\/script")


def inline_assets_js(assets):
    """Everything except the payload bytes, which go in inert HTML blocks."""
    chunks = ["var INLINE_ASSETS={"]
    for key, (kind, data) in assets.items():
        if kind != "text":
            continue  # emitted separately, see payload_blocks()
        chunks.append(f"{json.dumps(key)}:{json.dumps(data)},")
    chunks.append("};")
    return "\n".join(chunks)


def payload_blocks(assets):
    """Emit `<script type="text/plain" id="payload-...">` blocks."""
    out = []
    for i, (key, (kind, data)) in enumerate(assets.items()):
        if kind == "text":
            continue
        text = payload_script(base64.b64encode(data).decode("ascii"))
        out.append(
            f'<script type="text/plain" id="payload-{i}" data-name="{html.escape(key)}">'
            f"{text}</script>"
        )
    return "\n".join(out)


def replace_load_module(loader_src, replacement):
    """Swap the stock loadModule() body for the single-file boot sequence."""
    load_module = "loadModule:function(e){"
    j = loader_src.find(load_module)
    if j < 0:
        raise SystemExit("UnityLoader.js layout changed upstream; update tools/build.py")
    # the stock body ends right before the next top-level member, ",instantiate:"
    end = loader_src.find(",instantiate:function(", j)
    if end < 0:
        raise SystemExit("could not find the end of loadModule(); update tools/build.py")
    head = loader_src[: j + len(load_module)]
    tail = loader_src[end:]
    return head + replacement + "}" + tail


def build():
    ensure_vendor()
    commit = upstream_commit()
    log(f"upstream {commit}")

    log("packing payloads")
    assets = {}
    for _, fname in PAYLOADS:
        src = os.path.join(VENDOR, BUILD, fname)
        if not os.path.exists(src):
            raise SystemExit(f"missing upstream file {src}")
        # keyed by the filename Game.json references: resolveBuildUrl() maps the
        # shipped names 1:1 onto these keys
        assets[fname] = ("bytes", recompress_gzip(fname, src))
    total = sum(len(v[1]) for v in assets.values())

    log("inlining template assets")
    with open(os.path.join(VENDOR, TEMPLATE, "style.css"), encoding="utf-8") as fh:
        css = fh.read()
    # sprites were relative URLs inside the template folder
    for name in SPRITES:
        uri = "data:image/x-icon;base64," if name.endswith(".ico") else "data:image/png;base64,"
        uri += base64.b64encode(read(os.path.join(VENDOR, TEMPLATE, name))).decode("ascii")
        css = css.replace(f"url('{name}')", f"url({uri})")
    assets["_css"] = ("text", css)

    with open(os.path.join(VENDOR, TEMPLATE, "UnityProgress.js"), encoding="utf-8") as fh:
        assets["_progress"] = ("text", fh.read())

    with open(os.path.join(ROOT, "src", "touch-controls.js"), encoding="utf-8") as fh:
        assets["_touch"] = ("text", fh.read())

    with open(os.path.join(VENDOR, BUILD, "UnityLoader.js"), encoding="utf-8") as fh:
        loader = fh.read()

    with open(os.path.join(VENDOR, BUILD, "WebGL.json"), encoding="utf-8") as fh:
        game = json.load(fh)

    with open(os.path.join(ROOT, "src", "inline-payload.js"), encoding="utf-8") as fh:
        injector = fh.read()
    injector = re.sub(r"/\*.*?\*/", "", injector, count=1, flags=re.S)  # drop header comment
    injector = injector.strip()

    # the payload keys are the original build filenames, which is exactly what
    # the stock resolveBuildUrl() produces for Game.json's urls
    game.pop("cacheControl", None)  # nothing is fetched, nothing to revalidate

    # This mirrors the stock loadModule() exactly, including *when* the data job
    # is scheduled: from a preRun hook, pushed before the runtime is allowed to
    # run.
    #
    # Placement matters twice over:
    #
    #  1. addRunDependency("processDataJob") must be paired with the
    #     removeRunDependency() at the end of processDataJob. Without the pair
    #     the counter drops through 1 -> 0, run() fires early and the wasm
    #     global constructors dereference a Module["asm"] that the async
    #     instantiation has not attached yet:
    #       TypeError: undefined is not an object (evaluating
    #       'Module["asm"]["__GLOBAL__sub_I_..."].apply')
    #
    #  2. The hook must exist *before* the framework script is evaluated. The
    #     framework snapshots Module into moduleOverrides (which copies the
    #     preRun array by reference), then does Module["preRun"]=[] and finally
    #     restores moduleOverrides - so anything pushed to preRun after that
    #     snapshot but before the framework runs is discarded. In stock Unity
    #     this never bites: instantiate() runs loadModule() and the framework
    #     is only loaded later, by processWasmFrameworkJob. So the data job is
    #     scheduled from inside processWasmFrameworkJob's callback here too.
    #
    # The guard keeps the boot idempotent: a second loadModule() call (stray
    # duplicate event, embedder re-instantiating) is ignored rather than
    # throwing Unity's "job '...' has been already scheduled".
    boot = (
        "if(e.__inlineBooted)return;e.__inlineBooted=!0;"
        "UnityLoader.instantiateInlinePayload(e,INLINE_ASSETS);"
        "UnityLoader.Job.schedule(e,'downloadWasmCode',[],function(i,j){"
        "i.inlineReady['WebGL.wasm.code.unityweb'].then(function(raw){j.complete(raw)})}),"
        "UnityLoader.Job.schedule(e,'processWasmCode',['downloadWasmCode'],"
        "UnityLoader.processWasmCodeJob),"
        "UnityLoader.Job.schedule(e,'downloadWasmFramework',[],function(i,j){"
        "i.inlineReady['WebGL.wasm.framework.unityweb'].then(function(raw){j.complete(raw)})}),"
        "UnityLoader.Job.schedule(e,'setupIndexedDB',[],UnityLoader.setupIndexedDBJob),"
        "UnityLoader.Job.schedule(e,'processWasmFramework',"
        "['downloadWasmFramework','processWasmCode','setupIndexedDB'],"
        "UnityLoader.processWasmFrameworkJobWithDataJob);"
    )

    # `boot` replaces the stock loadModule() body: the payload jobs are scheduled
    # here so Unity's own decompressors and unpackers do the work.
    loader = replace_load_module(loader, boot)
    # The injector is plain top-level code and is appended after the object
    # literal: the loader file is parsed as a whole before any of it executes.
    loader = loader + "\n" + injector + "\n"

    # sanity checks on the two splices
    assert loader.count("instantiateInlinePayload") == 2, loader.count("instantiateInlinePayload")
    assert "inlineReady['WebGL.data.unityweb']" in loader

    title = html.escape(game["productName"])
    game_json = json.dumps(game).replace("</", "<\\/")
    page = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} — single-file build</title>
<meta name="description" content="{title} (Unity WebGL) compiled by Jokarcana into one self-contained HTML file.">
<meta name="generator" content="tools/build.py @ upstream {commit[:12]}">
<style>
html,body{{margin:0;padding:0;background:{html.escape(game.get("backgroundColor", "#231F20"))};color:#c9c3bd;
font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;overflow:hidden}}
#wrap{{position:fixed;inset:0;display:flex;flex-direction:column}}
#stage{{position:relative;flex:1 1 auto;min-height:0;display:flex;align-items:center;justify-content:center}}
#gameContainer{{width:960px;height:600px;max-width:100%;max-height:100%;background:#231F20;
background-position:center;background-size:cover}}
#gameContainer canvas{{display:block;width:100%!important;height:100%!important}}
#bar{{flex:0 0 auto;display:flex;align-items:center;gap:10px;padding:6px 12px;
background:#1b1819;border-top:1px solid #000}}
#bar .name{{flex:1 1 auto;font-weight:600;letter-spacing:.2px}}
#bar .name small{{font-weight:400;opacity:.55;margin-left:8px}}
#bar button{{font:inherit;color:#e8e2db;background:#37312f;border:1px solid #4a4340;border-radius:5px;
padding:5px 12px;cursor:pointer}}
#bar button:hover{{background:#443c39}}
#bar button:active{{transform:translateY(1px)}}
.toast{{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);max-width:min(46rem,86vw);
background:#241f20ee;border:1px solid #5c4a42;border-radius:10px;padding:18px 22px;line-height:1.55;
font-size:14px;color:#e9e1d8;display:none}}
.toast h2{{margin:0 0 6px;font-size:15px;color:#f2b880}}
.toast code{{font-size:12px;word-break:break-all;opacity:.8}}
#hint{{position:fixed;right:10px;bottom:44px;opacity:.35;font-size:11px;pointer-events:none}}
/* stock Unity splash styles, unchanged from TemplateData/style.css */
{assets["_css"][1]}
</style>
</head>
<body>
<div id="wrap">
  <div id="stage">
    <div id="gameContainer"></div>
    <div class="toast" id="toast"></div>
  </div>
  <div id="bar">
    <span class="name">{title}<small>single-file · {total / 1048576:.1f} MB compressed</small></span>
    <button id="fs" type="button" title="Toggle fullscreen">Fullscreen</button>
  </div>
</div>
<div id="hint">controls: WASD / arrows · space to start</div>
<script>
{inline_assets_js(assets)}
</script>
{payload_blocks(assets)}
<script>
{assets["_progress"][1]}
</script>
<script>
{assets["_touch"][1]}
</script>
<script>
{loader}
</script>
<script>
(function () {{
  var GAME_JSON = {game_json};
  var btn = document.getElementById("fs"), toast = document.getElementById("toast"), inst;
  /* A blank page with no dialog is the worst possible failure: it looks like
     the file simply does not open. Record every uncaught error and show the
     toast if the game has not started within a few seconds. */
  var started = false;
  function show(msg, detail) {{
    toast.style.display = "block";
    toast.innerHTML = "<h2>" + msg + "</h2><code>" + (detail || "") + "</code>";
  }}
  function fail(msg, detail) {{
    show(msg, detail);
  }}
  window.addEventListener("error", function (ev) {{
    if (started) return;
    show(
      "The game could not start",
      (ev && ev.message ? ev.message : "script error") +
        (ev && ev.filename ? "  (" + ev.filename.split("/").pop() + ":" + ev.lineno + ")" : "")
    );
  }});
  window.addEventListener("unhandledrejection", function (ev) {{
    if (started) return;
    var r = ev && ev.reason;
    show("The game could not start", String((r && (r.message || r)) || "unhandled rejection"));
  }});
  btn.addEventListener("click", function () {{
    if (!inst) return;
    inst.SetFullscreen(document.fullscreenElement ? 0 : 1);
  }});
  document.addEventListener("fullscreenchange", function () {{
    btn.textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
  }});
  /* DecompressionStream is the fast path (Chrome/Edge 80+, Firefox 113+,
     Safari 16.4+); the injector falls back to Unity's bundled gzip inflater */
  try {{
    /* Serve the game config from memory instead of fetching it. Nothing else
       in this build performs a request: the payloads are already inlined. */
    /* Collect the base64 payloads from their inert text blocks. Nothing here
       is JavaScript source, so the HTML parser has already handed the bytes
       over as plain strings and no giant statement was ever compiled. */
    var blocks = document.querySelectorAll('script[type="text/plain"][data-name]');
    for (var bi = 0; bi < blocks.length; bi++) {{
      INLINE_ASSETS[blocks[bi].getAttribute("data-name")] = blocks[bi].textContent;
    }}
    var RealXHR = window.XMLHttpRequest;
    window.XMLHttpRequest = function () {{
      var xhr = new RealXHR(), url = "";
      return new Proxy(xhr, {{
        get: function (t, k) {{
          if (k === "open") return function (m, u) {{ url = String(u); return t.open.apply(t, arguments); }};
          if (k === "send") return function () {{
            if (/Game\.json$|WebGL\.json$/.test(url)) {{
              setTimeout(function () {{
                var text = JSON.stringify(GAME_JSON);
                try {{ t.status = 200; t.statusText = "OK"; }} catch (e) {{}}
                Object.defineProperty(t, "responseText", {{ value: text, configurable: true }});
                Object.defineProperty(t, "response", {{ value: text, configurable: true }});
                /* ONE notification only. dispatchEvent("load") already invokes
                   the onload handler when it was assigned as a property, so
                   calling t.onload() as well fired it twice -> loadModule()
                   ran twice -> "job '...' has been already scheduled".
                   The direct call is kept for handlers that only added a
                   listener and never set .onload (older Safari quirks). */
                var fired = false;
                if (xhr.dispatchEvent) {{
                  try {{ xhr.dispatchEvent(new Event("load")); fired = true; }} catch (e) {{}}
                }}
                if (!fired && typeof t.onload === "function") t.onload();
              }}, 0);
              return;
            }}
            return t.send.apply(t, arguments);
          }};
          var v = t[k];
          return typeof v === "function" ? v.bind(t) : v;
        }},
        set: function (t, k, v) {{ t[k] = v; return true; }}
      }});
    }};

    inst = UnityLoader.instantiate("gameContainer", "WebGL.json", {{ onProgress: UnityProgress }});
    var module = inst.Module;
    UnityLoader.__module = module;
    module.print = function (m) {{ console.log("[unity]", m); }};
    module.printErr = function (m) {{ console.error("[unity!]", m); }};
    /* instantiate() fetched the config through the shim above and has already
       called the rewritten loadModule(), which decodes the payloads */
    /* Unity calls postRun once the engine is up; that is the real signal that
       the game has started, and it clears the watchdog below */
    module.postRun.push(function () {{
      window.__tanukiRunning = true;
      started = true;
      if (toast.__watchdog) toast.style.display = "none";
    }});
    if (window.__tanukiProbe === null) window.__tanukiProbe = inst;
    /* Nothing visible after 8s? Say so rather than showing a blank frame. The
       message removes itself the moment the engine starts, so it can never sit
       on top of a running game. */
    var watchdog = setTimeout(function () {{
      if (started) return;
      if (toast.style.display === "block" && !toast.__watchdog) return;
      /* re-check the runtime before blaming the page: a slow first frame is
         not a stuck boot, and showing a scary message over a working game is
         worse than showing nothing */
      var live = inst && inst.Module && inst.Module.asm;
      if (live) {{ started = true; return; }}
      toast.__watchdog = true;
      show(
        "Still loading\u2026",
        "Embedded payload: " +
          (window.INLINE_ASSETS ? "present" : "MISSING") +
          ", wasm compiled: " +
          (window.__tanukiProbe && window.__tanukiProbe.Module && window.__tanukiProbe.Module.asm ? "yes" : "no")
      );
    }}, 8000);
    /* postRun is not a dependable signal: Unity's _main installs an infinite
       main loop, so emscripten unwinds the stack and postRun can be skipped
       even though the game is running. Poll the runtime state instead - wasm
       attached and calledRun set means the engine got through boot and is
       executing - and clear the notice as soon as that is true. */
    var poll = setInterval(function () {{
      if (started) {{
        clearInterval(poll);
        if (toast.__watchdog) toast.style.display = "none";
        return;
      }}
      var m = inst && inst.Module;
      /* "running" has three shapes in practice:
           - asm attached and calledRun set (the engine got through boot)
           - asm attached at all (Unity is inside its main loop, which is where
             it stays forever; postRun never runs and calledRun may stay unset)
           - a canvas that has been resized to the real framebuffer           */
      var live = m && m.asm;
      if (live) {{
        started = true;
        clearTimeout(watchdog);
        clearInterval(poll);
        if (toast.__watchdog) toast.style.display = "none";
      }}
    }}, 500);
    /* surface decode failures, which otherwise only reach the console */
    setTimeout(function () {{
      if (module.__inlineErrors && module.__inlineErrors.length)
        fail("Could not unpack the game data", module.__inlineErrors.join(" · "));
    }}, 3000);
  }} catch (err) {{
    fail("The game could not start", err && err.message);
  }}
}})();
</script>
</body>
</html>
"""
    tmp = OUT + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(page)
    os.replace(tmp, OUT)
    log(f"wrote {OUT}  ({os.path.getsize(OUT) / 1048576:.2f} MiB)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--clean", action="store_true", help="rebuild the compressed payload cache")
    ap.add_argument("--check", action="store_true", help="run the headless smoke test after building")
    args = ap.parse_args()
    if args.clean and os.path.isdir(CACHE):
        shutil.rmtree(CACHE)
    build()
    if args.check:
        node = shutil.which("node")
        if not node:
            raise SystemExit("--check needs node on PATH")
        os.execv(node, [node, "--max-old-space-size=3000", os.path.join(ROOT, "tools", "test", "smoke.js")])


if __name__ == "__main__":
    main()
