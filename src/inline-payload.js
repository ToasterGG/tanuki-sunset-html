/*
 * Tanuki Sunset — single-file inline payload injector.
 *
 * Build-time: tools/build.py appends this file to the original Unity 5 loader
 * (Build/UnityLoader.js) and rewrites the stock loadModule() so it schedules
 * the payload jobs through it:
 *
 *     loadModule:function(e){ UnityLoader.instantiateInlinePayload(e,INLINE_ASSETS)…
 *
 * The stock download pipeline is bypassed for these three files because it
 * computes overall progress from `buildDownloadProgress` and runs any job whose
 * payload is already present synchronously — the wasm/data jobs would race the
 * asynchronous decode.
 *
 * Frames are embedded as gzip (the ".unityweb" files already were). In the
 * browser they arrive as: base64 -> Uint8Array -> DecompressionStream("gzip"),
 * and Unity then consumes the uncompressed bytes directly.
 */
/*
 * processWasmFrameworkJob, plus the data-unpack job scheduled from a preRun
 * hook - exactly where the stock loadModule() puts it.
 *
 * Why a preRun hook at all: processDataJob ends by calling
 * removeRunDependency("processDataJob"), so a matching addRunDependency() has
 * to run first or the runtime's dependency counter goes negative, run() fires
 * early, and the wasm global constructors execute against an unset
 * Module["asm"] ("undefined is not an object (evaluating 'Module["asm"]...')").
 *
 * Why *after* the framework loads, not in loadModule: the framework snapshots
 * Module into moduleOverrides (copying preRun by reference), then assigns
 * Module["preRun"]=[] and finally restores the snapshot. Any hook pushed in
 * between the snapshot and the framework's evaluation is thrown away. Stock
 * Unity never sees this because its instantiate() calls loadModule() first and
 * loads the framework afterwards, so this is the faithful equivalent.
 */
UnityLoader.processWasmFrameworkJobWithDataJob = function (e, job) {
  UnityLoader.processWasmFrameworkJob.call(UnityLoader.Job, e, {
    complete: function () {
      UnityLoader.Job.schedule(e, 'downloadData', [], function (inst, djob) {
        e.inlineReady['WebGL.data.unityweb'].then(
          function (raw) {
            djob.complete(raw);
          },
          function () {
            djob.complete(new Uint8Array(0));
          }
        );
      });
      e.addRunDependency('processDataJob');
      UnityLoader.Job.schedule(e, 'processData', ['downloadData'], UnityLoader.processDataJob);
      job.complete();
    },
  });
};

UnityLoader.instantiateInlinePayload = function (e, A) {
  /* the page calls this with the Module it instantiated; loadModule() calls it
     with `this`, i.e. UnityLoader itself, so fall back to the recorded module */
  e = UnityLoader.__module || e;
  /* already decoded (or decoding) for this module: reuse it */
  if (e.inlineReady && e.inlineReady.__started) return Promise.resolve();
  var errors = (e.__inlineErrors = []),
    /* key -> Promise<Uint8Array>; downloadJob waits on these */
    ready = (e.inlineReady = { __started: true }),
    module = UnityLoader.Job, /* the stock job engine expects Module here */
    jobs = (module.Jobs = module.Jobs || {}),
    decodeB64 = function (b64) {
      var W = 1048576,
        last = b64.length,
        pad = b64.charCodeAt(last - 1) === 61 ? (b64.charCodeAt(last - 2) === 61 ? 2 : 1) : 0,
        out = new Uint8Array(((last / 4) | 0) * 3 - pad),
        at = 0;
      for (var i = 0; i < last; i += W) {
        var bin = atob(b64.slice(i, Math.min(i + W, last)));
        for (var j = 0; j < bin.length; j++) out[at++] = bin.charCodeAt(j);
      }
      return out;
    },
    /* gzip framing is kept, so the browser inflates it natively */
    gunzip = function (gz) {
      if ("DecompressionStream" in window)
        return new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip")))
          .arrayBuffer()
          .then(function (b) {
            return new Uint8Array(b);
          });
      /* very old browsers: Unity ships its own synchronous gzip inflater.
         (Compression.decompress() is the dispatcher and would treat a plain
         gzip file as identity, so call the gzip decompressor directly.) */
      return Promise.resolve(UnityLoader.Compression.gzip.decompress(gz));
    },
    report = function (key, loaded) {
      var progress = e.buildDownloadProgress,
        entry = progress[key];
      if (!entry) {
        entry = progress[key] = {
          started: !0,
          finished: !1,
          lengthComputable: !1,
          total: 0,
          loaded: 0,
        };
      }
      entry.loaded = loaded;
      if (loaded >= 1) {
        entry.finished = !0;
        entry.total = entry.total || 1;
      }
      UnityLoader.Progress.update(e, key, {
        type: loaded >= 1 ? "load" : "progress",
        lengthComputable: !1,
        total: 0,
        loaded: 0,
      });
    },
    /* keys are the original build filenames, i.e. exactly what the stock
       resolveBuildUrl() produces for Game.json's urls */
    keys = ["WebGL.wasm.code.unityweb", "WebGL.wasm.framework.unityweb", "WebGL.data.unityweb"],
    /* the base64 sources are the single largest allocation in the page (70 MiB
       of characters plus their UTF-16 backing store). Decode them one at a
       time and drop the source immediately: keeping all three alive alongside
       their inflated copies cost ~670 MiB of RSS before Unity even allocated
       its 256 MB wasm heap, which is enough to OOM a renderer and leave a
       blank frame with no error. */
    release = function (key) {
      try {
        A[key] = null;
      } catch (err) {
        /* ignore */
      }
    };

  keys.forEach(function (key) {
    if (!A[key]) return;
    report(key, 0.001);
    /* decode is synchronous; inflating is the asynchronous half */
    var source = A[key];
    var promise = (ready[key] = new Promise(function (resolve) {
      resolve(decodeB64(source));
      source = null;
      release(key);
    }).then(gunzip));
    promise.then(
      function (raw) {
        source = null;
        release(key);
        A[key] = raw;
        /* same shape a finished XHR download leaves behind */
        e.buildDownloadProgress[key].finished = !0;
        report(key, 1);
      },
      function (err) {
        var msg = key + ": " + (err && err.message ? err.message : err);
        errors.push(msg);
        console.error("Tanuki Sunset: " + msg);
        report(key, 1);
      }
    );
    /* Job.schedule's first argument is the Module (it owns .Jobs); the bytes
       are what the stock downloadJob would have returned for this key */
    UnityLoader.Job.schedule(module, key, [], function (inst, job) {
      ready[key].then(
        function (raw) {
          job.complete(raw);
        },
        function () {
          job.complete(new Uint8Array(0));
        }
      );
    }, {});
  });

  var pending = Promise.all(keys.filter(function (k) { return A[k] || ready[k]; }).map(function (k) { return ready[k]; }));
  /* once everything is inflated the base64 strings (and their backing stores)
     are dead weight; a page-level reference would keep them alive for the
     lifetime of the tab */
  pending.then(
    function () {
      keys.forEach(release);
    },
    function () {
      keys.forEach(release);
    }
  );
  return pending;
};
