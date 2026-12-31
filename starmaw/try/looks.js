// The game stops each time the browser has to build one of its hundreds of looks (shader programs). This builds them all
// at once, beside the download, and hands each to the game when it asks. An unknown one is built the usual way.
// Also counts the time the game stood still for the ones that weren't ready.
window.Looks = (function () {
  'use strict';
  var P = WebGL2RenderingContext.prototype, o = {};
  var names = ['createShader', 'createProgram', 'attachShader', 'detachShader', 'linkProgram', 'useProgram', 'deleteProgram', 'getProgramParameter', 'getProgramInfoLog',
    'bindAttribLocation', 'transformFeedbackVaryings',
    'shaderSource', 'compileShader', 'getShaderParameter', 'getShaderInfoLog', 'deleteShader'];
  names.forEach(function (n) { o[n] = P[n]; });
  var it = { ready: 0, used: 0, late: 0, stall: 0, list: [], seen: 0, keep: /[?&]rec=1/.test(location.search) };
  var waiting = new Map();                         // key -> programs built ahead
  var known = new Set();                           // sources that were built ahead
  var SEP = '\u0001';
  // sources are long (60 thousand letters) and there are hundreds, so only a short fingerprint of each is kept
  var print = function (s) {
    for (var i = 0, a = 0xdeadbeef, b = 0x41c6ce57, c; i < s.length; i++) { c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length;
  };
  var keyOf = function (l) { return l.v + SEP + l.f + SEP + JSON.stringify(l.b) + SEP + JSON.stringify(l.t); };
  var real = function (p) { return p && p._real || p; };
  var timed = function (f) { var t = performance.now(), r = f(); it.stall += performance.now() - t; return r; };

  it.ahead = function (gl, list) {
    gl.getExtension('KHR_parallel_shader_compile');
    var shaders = new Map(), i = 0;
    var shader = function (type, src) {
      var k = type + print(src), s = shaders.get(k);
      if (!s) { s = o.createShader.call(gl, type); o.shaderSource.call(gl, s, src); o.compileShader.call(gl, s); s._k = k; shaders.set(k, s); known.add(k); }
      return s;
    };
    // a few at a time, so the page keeps moving; nothing here asks for a result, so nothing waits
    return new Promise(function (done) {
      var some = function () {
        for (var end = Math.min(i + 8, list.length); i < end; i++) {
          var l = list[i], p = o.createProgram.call(gl);
          var v = shader(gl.VERTEX_SHADER, l.v()), f = shader(gl.FRAGMENT_SHADER, l.f());
          o.attachShader.call(gl, p, v); o.attachShader.call(gl, p, f);
          l.b.forEach(function (b) { o.bindAttribLocation.call(gl, p, b[0], b[1]); });
          if (l.t) o.transformFeedbackVaryings.call(gl, p, l.t[0], l.t[1]);
          o.linkProgram.call(gl, p);
          var k = keyOf({ v: v._k, f: f._k, b: l.b, t: l.t }); if (!waiting.has(k)) waiting.set(k, []); waiting.get(k).push(p);
          it.ready++;
        }
        if (i < list.length) setTimeout(some, 0); else { gl.flush(); done(); }
      };
      some();
    });
  };
  // how many of them the graphics chip has finished
  it.finished = function (gl) {
    var x = gl.getExtension('KHR_parallel_shader_compile'), n = 0, all = 0;
    waiting.forEach(function (ps) { ps.forEach(function (p) { all++; if (!x || o.getProgramParameter.call(gl, p, x.COMPLETION_STATUS_KHR)) n++; }); });
    return all ? n / all : 1;
  };

  P.createShader = function (t) { var s = o.createShader.call(this, t); s._type = t; return s; };
  P.shaderSource = function (s, src) { s._k = s._type + print(src); if (it.keep) s._src = src; o.shaderSource.call(this, s, src); };
  P.compileShader = function (s) { if (known.has(s._k)) s._put_off = true; else { it.late++; o.compileShader.call(this, s); } };
  P.getShaderParameter = function (s, w) { if (s._put_off && w === this.COMPILE_STATUS) return true; var gl = this; return timed(function () { return o.getShaderParameter.call(gl, s, w); }); };
  P.getShaderInfoLog = function (s) { return s._put_off ? '' : o.getShaderInfoLog.call(this, s); };
  P.createProgram = function () { var p = o.createProgram.call(this); p._sh = []; p._b = []; p._t = null; return p; };
  P.attachShader = function (p, s) { p._sh.push(s); o.attachShader.call(this, p, s); };
  P.detachShader = function (p, s) { o.detachShader.call(this, p, s); };
  P.bindAttribLocation = function (p, i, n) { p._b.push([i, n]); o.bindAttribLocation.call(this, p, i, n); };
  P.transformFeedbackVaryings = function (p, v, m) { p._t = [Array.from(v), m]; o.transformFeedbackVaryings.call(this, p, v, m); };
  P.linkProgram = function (p) {
    var gl = this, l = { b: p._b, t: p._t };
    p._sh.forEach(function (s) { if (s._type === gl.VERTEX_SHADER) { l.v = s._k; l.vs = s._src; } else { l.f = s._k; l.fs = s._src; } });
    it.seen++; if (it.keep) it.list.push(l);
    var some = waiting.get(keyOf(l));
    if (some && some.length) { p._real = some.pop(); it.used++; return; }
    p._sh.forEach(function (s) { if (s._put_off) { s._put_off = false; o.compileShader.call(gl, s); } });
    o.linkProgram.call(gl, p);
  };
  P.useProgram = function (p) { o.useProgram.call(this, p && p._real || p); };
  P.getProgramParameter = function (p, w) { var gl = this; return timed(function () { return o.getProgramParameter.call(gl, real(p), w); }); };
  // everything else that is asked about a program goes to the one that was built
  ['getProgramInfoLog', 'getUniformLocation', 'getUniformBlockIndex', 'uniformBlockBinding', 'getAttribLocation', 'validateProgram', 'getActiveUniform', 'getActiveAttrib',
    'getActiveUniforms', 'getActiveUniformBlockName', 'getActiveUniformBlockParameter', 'getUniformIndices', 'getFragDataLocation', 'getTransformFeedbackVarying', 'getAttachedShaders', 'getUniform'].forEach(function (n) {
    var old = P[n];
    P[n] = function (p, a, b) { return arguments.length > 2 ? old.call(this, real(p), a, b) : old.call(this, real(p), a); };
  });
  P.deleteProgram = function (p) { if (p && p._real) { o.deleteProgram.call(this, p._real); } o.deleteProgram.call(this, p); };

  // for making the list (tests): every source once. pack_looks.py makes the file from it, unpack reads that.
  it.pack = function () {
    var src = [], at = new Map(), n = function (s) { if (!at.has(s)) { at.set(s, src.length); src.push(s); } return at.get(s); };
    return { src: src, all: it.list.map(function (l) { return [n(l.vs), n(l.fs), l.b, l.t]; }) };
  };
  it.unpack = function (d) {
    var text = function (n) { return function () { return d.src[n].map(function (i) { return d.pieces[i]; }).join(''); }; };
    return d.all.map(function (a) { return { v: text(a[0]), f: text(a[1]), b: a[2], t: a[3] }; });
  };
  return it;
})();
