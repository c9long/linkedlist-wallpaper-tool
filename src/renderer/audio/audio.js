/* Captures system audio (WASAPI loopback) and streams a 64-band spectrum per channel. */
(function () {
  'use strict';
  var api = window.fweAudio;
  var BANDS = 64;
  var MIN_HZ = 32;
  var MAX_HZ = 16000;
  // A capture can die without saying so: started while a fullscreen game was closing, it delivered nothing but
  // silence until the window was reopened, and audio-reactive wallpapers stood still. So the capture is restarted
  // when its track ends, when the audio devices change, when the audio engine stops, when it fails to start, and
  // after a stretch of pure silence (true silence can't be told apart from a dead capture, so this repeats, less and
  // less often, while the silence lasts).
  var SILENCE_RESTART_MS = 15000;
  var SILENCE_RESTART_MAX_MS = 300000;
  var RETRY_MS = 2000;
  var RETRY_MAX_MS = 60000;

  var cur = null; // the running capture: { stream, ctx, timer }
  var starting = false;
  var retryMs = RETRY_MS;
  var retryTimer = null;
  var silenceLimit = SILENCE_RESTART_MS; // grows while the silence lasts, back to 15 s once there is sound

  async function getStream() {
    try {
      return await navigator.mediaDevices.getDisplayMedia({ audio: true, video: { width: 16, height: 16, frameRate: 1 } });
    } catch (err) {
      // Older capture path; also loopback on Windows.
      return navigator.mediaDevices.getUserMedia({
        audio: { mandatory: { chromeMediaSource: 'desktop' } },
        video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 16, maxHeight: 16, maxFrameRate: 1 } },
      });
    }
  }

  function stop() {
    var c = cur;
    cur = null;
    window.__fweCapture = null;
    if (!c) return;
    clearInterval(c.timer);
    c.stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { /* already gone */ } });
    c.ctx.close().catch(function () {});
  }

  /** Throw the current capture away and start a new one. `quiet` restarts are not reported to the log. */
  function restart(reason, quiet) {
    if (starting) return;
    stop();
    api.status({ running: false, restart: reason, quiet: !!quiet });
    start();
  }

  function retryLater(error) {
    api.status({ running: false, error: error });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(start, retryMs);
    retryMs = Math.min(RETRY_MAX_MS, retryMs * 2);
  }

  async function start() {
    if (starting || cur) return;
    starting = true;
    clearTimeout(retryTimer);
    var stream;
    try {
      stream = await getStream();
    } catch (err) {
      starting = false;
      retryLater((err && err.message) || String(err));
      return;
    }
    starting = false;
    var track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach(function (t) { t.stop(); });
      retryLater('No system audio track available');
      return;
    }
    // Only the audio is needed; video frames are discarded (track kept alive at 1 fps).
    var ctx = new AudioContext({ latencyHint: 'playback' });
    if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    var src = ctx.createMediaStreamSource(new MediaStream([track]));
    var split = ctx.createChannelSplitter(2);
    src.connect(split);
    function analyser() {
      var a = ctx.createAnalyser();
      a.fftSize = 2048;
      a.smoothingTimeConstant = 0.55;
      a.minDecibels = -95;
      a.maxDecibels = -25;
      return a;
    }
    var L = analyser();
    var R = analyser();
    split.connect(L, 0);
    split.connect(R, 1);
    // Keep the graph pulled without making any sound.
    var sink = ctx.createGain();
    sink.gain.value = 0;
    L.connect(sink);
    R.connect(sink);
    sink.connect(ctx.destination);

    var binHz = ctx.sampleRate / L.fftSize;
    var maxBin = L.frequencyBinCount - 1;
    var edges = [];
    for (var b = 0; b <= BANDS; b++) {
      var hz = MIN_HZ * Math.pow(MAX_HZ / MIN_HZ, b / BANDS);
      edges.push(Math.min(maxBin, Math.max(1, Math.round(hz / binHz))));
    }
    var fl = new Uint8Array(L.frequencyBinCount);
    var fr = new Uint8Array(R.frequencyBinCount);

    function band(arr, b) {
      var lo = edges[b];
      var hi = Math.max(lo + 1, edges[b + 1]);
      var m = 0;
      for (var i = lo; i < hi && i <= maxBin; i++) if (arr[i] > m) m = arr[i];
      var v = m / 255;
      v = Math.pow(v, 1.7) * (0.85 + 0.6 * (b / BANDS)); // tame bass, lift treble a little
      return Math.min(1.5, v);
    }

    var c = { stream: stream, ctx: ctx, src: src, timer: 0, startedAt: performance.now() };
    var lastSound = performance.now();
    c.timer = setInterval(function () {
      if (cur !== c) return;
      if (track.readyState === 'ended') { restart('the audio track ended'); return; }
      if (ctx.state === 'closed') { restart('the audio engine closed'); return; }
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      L.getByteFrequencyData(fl);
      R.getByteFrequencyData(fr);
      var rightSilent = true;
      for (var k = 0; k < fr.length; k += 8) if (fr[k]) { rightSilent = false; break; }
      var src2 = rightSilent ? fl : fr; // mono sources: mirror left into right
      var out = new Array(BANDS * 2);
      var any = false;
      for (var b2 = 0; b2 < BANDS; b2++) {
        out[b2] = band(fl, b2);
        out[BANDS + b2] = band(src2, b2);
        if (out[b2] > 0 || out[BANDS + b2] > 0) any = true;
      }
      api.send(out);
      var now = performance.now();
      if (any) {
        lastSound = now;
        silenceLimit = SILENCE_RESTART_MS;
      } else if (now - lastSound > silenceLimit) {
        silenceLimit = Math.min(SILENCE_RESTART_MAX_MS, silenceLimit * 2);
        // Routine while nothing plays, so not logged.
        restart('no sound for ' + Math.round((now - lastSound) / 1000) + ' s', true);
      }
    }, 33);
    track.addEventListener('ended', function () { if (cur === c) restart('the audio track ended'); });
    ctx.addEventListener('statechange', function () {
      if (cur !== c) return;
      if (ctx.state === 'suspended') ctx.resume().catch(function () {});
      else if (ctx.state === 'closed') restart('the audio engine closed');
    });
    cur = c;
    window.__fweCapture = c; // for diagnostics only
    retryMs = RETRY_MS;
    api.status({ running: true });
  }

  // A new default output device (headphones, a game switching outputs) needs a new loopback capture.
  var deviceTimer = null;
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', function () {
      clearTimeout(deviceTimer);
      deviceTimer = setTimeout(function () {
        // A capture only seconds old already uses the new device (and must not restart itself in a loop).
        if (cur && performance.now() - cur.startedAt > 3000) restart('the audio devices changed');
      }, 1000);
    });
  }

  start();
})();
