/* Captures system audio (WASAPI loopback) and streams a 64-band spectrum per channel. */
(function () {
  'use strict';
  var api = window.fweAudio;
  var BANDS = 64;
  var MIN_HZ = 32;
  var MAX_HZ = 16000;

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

  async function start() {
    var stream;
    try {
      stream = await getStream();
    } catch (err) {
      api.status({ running: false, error: (err && err.message) || String(err) });
      return;
    }
    if (!stream.getAudioTracks().length) {
      api.status({ running: false, error: 'No system audio track available' });
      return;
    }
    // Only the audio is needed; video frames are discarded (track kept alive at 1 fps).
    var ctx = new AudioContext({ latencyHint: 'playback' });
    if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    var src = ctx.createMediaStreamSource(new MediaStream(stream.getAudioTracks()));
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

    setInterval(function () {
      L.getByteFrequencyData(fl);
      R.getByteFrequencyData(fr);
      var rightSilent = true;
      for (var k = 0; k < fr.length; k += 8) if (fr[k]) { rightSilent = false; break; }
      var src2 = rightSilent ? fl : fr; // mono sources: mirror left into right
      var out = new Array(BANDS * 2);
      for (var b2 = 0; b2 < BANDS; b2++) {
        out[b2] = band(fl, b2);
        out[BANDS + b2] = band(src2, b2);
      }
      api.send(out);
    }, 33);

    stream.getAudioTracks()[0].addEventListener('ended', function () {
      api.status({ running: false, error: 'Audio capture ended' });
    });
    api.status({ running: true });
  }

  start();
})();
