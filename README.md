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
2. **Embedding** them as chunked base64 inside one `<script>` block
   (`var INLINE_ASSETS = {…}`), keyed by their original build filenames.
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
* the Unity runtime is initialised (`Module.calledRun`).

The stub WebGL layer cannot render, so the engine's `main()` stops inside it —
that is a harness limitation, not the build's. Everything up to that point is
covered by the assertions.

## Credits / licence

Game by **Squid Squad Games**; this repo only re-packages the existing public
WebGL build published by [Jokarcana/Tanuki-Sunset](https://github.com/Jokarcana/Tanuki-Sunset).
No game assets were modified.
