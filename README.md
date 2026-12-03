# Tanuki-Sunset — single-file HTML build

[Tanuki Sunset](https://github.com/Jokarcana/Tanuki-Sunset) (Unity 5 WebGL build,
© Squid Squad Games) compiled into **one self-contained HTML file**:

**`tanuki-sunset.html`** — 70 MB, works offline, double-click to play, no server,
no CORS problems, no school-network proxy complaints. Everything (Unity loader,
wasm, 57 MB game data, UI art) lives inside the file.

## How it works

The upstream repo ships the standard Unity 5 template:

```
Build/UnityLoader.js             Unity's job scheduler + wasm glue
Build/WebGL.json                 player config
Build/WebGL.data.unityweb        gzip'd asset bundle (57 MB unpacked)
Build/WebGL.wasm.code.unityweb   gzip'd wasm (17 MB unpacked)
Build/WebGL.wasm.framework.unityweb  gzip'd JS runtime
TemplateData/…                   splash art, CSS, progress script
```

`tools/build.py` produces the single file by:

1. **Re-packing** the three `.unityweb` payloads with `gzip -9`
   (same framing the originals use, so Unity's own decompression still applies).
2. **Embedding** them as base64 in inert `<script type="text/plain">` blocks,
   keyed by their original build filenames and read once at boot via
   `textContent`. Deliberately *not* a JavaScript string literal: a 70 MB
   statement has to be fully tokenised and compiled before the first line of
   the page runs, which is both slow and memory-hungry (peaked around 670 MiB).
   In an inert block the HTML parser hands the bytes over as plain text and the
   largest executable script is ~160 KB.
3. **Extending the stock loader** (`src/inline-payload.js`): `loadModule()` is
   rewritten to decode base64 → `DecompressionStream("gzip")` and schedule
   Unity's own job chain (`downloadWasmCode`, `processWasmCode`,
   `downloadWasmFramework`, `processWasmFramework`, `downloadData`,
   `processData`, `setupIndexedDB`) against the embedded bytes. Nothing is
   fetched; the splash-screen progress bar reports real decode progress.
4. **Inlining** the template CSS, splash PNGs, favicon and `UnityProgress.js`.
5. Serving `WebGL.json` from memory so `UnityLoader.instantiate()` (which
   expects a URL) sees its config without touching the network.

The runtime is still Unity's own wasm — behaviour, saves (IndexedDB `IDBFS`)
and controls are identical to the itch.io build.

### Size / speed notes

| | |
|---|---|
| single file | 70.2 MiB (93.4 % base64 payload) |
| first load | base64 decode + inflation of 78 MB, a second or two of CPU |
| fudge we rejected | recompressing with brotli would save ~7 MB, but Chrome (still, in 2026) does not implement `DecompressionStream("brotli")` |
| fudge we rejected | embedding raw bytes via `Uint8Array` literals is ~10 % bigger and parses far slower |

## Touch controls

The page ships on-screen pads for phones and tablets, themed to match the
game's dark splashes and warm sunset accent:

- **steering** pad (left) and **throttle** pad (right), each a pair of buttons
- **drag** a pad anywhere; **drag its corner grip** to resize the buttons
- layout and size are remembered in `localStorage`
- **Touch controls** button in the bottom bar hides/shows them
- buttons dispatch real `KeyboardEvent`s (`ArrowLeft`/`Right`/`Up`/`Down`, with
  the legacy `keyCode` fields Unity reads), so no engine hooks are involved

`node tools/test/touch.js` verifies this in jsdom: that each button emits the
right key events on both `document` and `window` (the propagation path Unity
listens on), that pads move and resize, that the layout persists, and that the
toggle works.

## Rebuilding

```bash
python3 tools/build.py          # incremental (reuses .assets/ cache)
python3 tools/build.py --clean  # re-download/recompress from upstream
```

The script clones `Jokarcana/Tanuki-Sunset` into `vendor/` (git-ignored) and
caches the recompressed payloads in `.assets/` (git-ignored). Output:
`tanuki-sunset.html`.

## Testing

```bash
node --max-old-space-size=3000 tools/test/smoke.js
```

There is no browser engine in the build sandbox, so the harness runs the exact
`<script>` blocks from the built file inside a Node VM with a DOM / WebGL /
IndexedDB emulation layer, and asserts:

* the embedded payloads decode to **byte-identical** upstream bytes (sha256);
* no network request is made (the config is served from memory);
* the wasm compiles, `processData` unpacks the 57 MB bundle into emscripten's FS,
  and every loader job completes;
* the runtime's run-dependency counter never goes negative, and `Module["asm"]`
  is attached before `run()` executes the wasm global constructors;
* the Unity runtime is initialised (`Module.calledRun`).

The last two guards exist because both only failed in a real browser:
`processDataJob` ends with `removeRunDependency("processDataJob")`, so the matching
`addRunDependency()` has to happen first, otherwise the counter goes negative,
`run()` fires before the asynchronous wasm instantiation attaches `Module["asm"]`,
and the engine dies with `undefined is not an object (evaluating 'Module["asm"]...')`.
The data job is therefore scheduled from a `preRun` hook pushed after the framework
script loads - the same point the stock `loadModule()` uses, and the only point that
works, because the framework snapshots `Module` into `moduleOverrides` and resets
`Module["preRun"]` while it initialises.

The stub WebGL layer cannot render, so the engine's `main()` stops inside it —
that is a harness limitation, not the build's. Everything up to that point is
covered by the assertions.

## Credits / licence

Game by **Squid Squad Games**; this repo only re-packages the existing public
WebGL build published by [Jokarcana/Tanuki-Sunset](https://github.com/Jokarcana/Tanuki-Sunset).
No game assets were modified.
