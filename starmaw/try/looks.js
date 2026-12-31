// The game asks the browser for hundreds of looks (shader programs), and nearly half of them are never drawn: the engine
// makes four of every material just in case, the heaviest ones. An iPhone runs out of graphics memory over that. So:
//  - A look is only built when something is drawn with it. Until then its questions are answered from a list made
//    beforehand (which uniforms and blocks it has), and what the game sets on it is kept and given to it later.
//  - The ones known to be drawn are built beside the download, a few at a time, so the game doesn't stop for them.
//  - The text of a shader is let go once its program is finished.
// A look that isn't on the list is built the usual way, at once.
window.Looks = (function () {
  'use strict';
  var P = WebGL2RenderingContext.prototype, o = {}, SEP = '\u0001';
  Object.getOwnPropertyNames(P).forEach(function (n) { var d = Object.getOwnPropertyDescriptor(P, n); if (typeof d.value === 'function') o[n] = d.value; });
  var it = { asked: 0, drawn: 0, ahead: 0, hit: 0, late: 0, stall: 0, failed: [], list: [], keep: /[?&]rec=1/.test(location.search) };
  var about = new Map();                           // key -> {u: [[name, size, type]], b: [block names]} of the listed ones
  var built = new Map();                           // key -> programs built ahead
  var cur = null;                                  // the program in use

  var print = function (s) {                       // sources are 60 thousand letters long: only a fingerprint is compared
    for (var i = 0, a = 0xdeadbeef, b = 0x41c6ce57, c; i < s.length; i++) { c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length;
  };
  var keyOf = function (v, f, b, t) { return v + SEP + f + SEP + JSON.stringify(b) + SEP + JSON.stringify(t); };
  var fail = function (gl, what, log) { if (it.failed.length < 3) it.failed.push(what + (gl.isContextLost() ? ' (picture lost)' : '') + ' at ' + it.drawn + ': ' + String(log).replace(/\s+/g, ' ').slice(0, 70)); };

  // builds one for real; nothing here waits for the result
  var make = function (gl, l) {
    var p = o.createProgram.call(gl); if (!p) return null;
    p._parts = [[gl.VERTEX_SHADER, l.v], [gl.FRAGMENT_SHADER, l.f]].map(function (a) {
      var s = o.createShader.call(gl, a[0]); o.shaderSource.call(gl, s, a[1]()); o.compileShader.call(gl, s); o.attachShader.call(gl, p, s); return s; });
    l.b.forEach(function (b) { o.bindAttribLocation.call(gl, p, b[0], b[1]); });
    if (l.t) o.transformFeedbackVaryings.call(gl, p, l.t[0], l.t[1]);
    o.linkProgram.call(gl, p);
    return p;
  };
  // its text isn't needed once it's finished
  var tidy = function (gl, p) { (p._parts || []).forEach(function (s) { o.detachShader.call(gl, p, s); o.deleteShader.call(gl, s); }); p._parts = null; };
  var check = function (gl, p) {
    if (o.getProgramParameter.call(gl, p, gl.LINK_STATUS)) return true;
    var log = o.getProgramInfoLog.call(gl, p); (p._parts || []).forEach(function (s) { log = o.getShaderInfoLog.call(gl, s) || log; });
    fail(gl, 'look', log); return false;
  };

  it.learn = function (list) { it.known = list; list.forEach(function (l) { l.k = keyOf(gl2.VERTEX_SHADER + print(l.v()), gl2.FRAGMENT_SHADER + print(l.f()), l.b, l.t); about.set(l.k, l); }); };
  var gl2 = WebGL2RenderingContext;
  // AT_ONCE under way at a time: all at once is what made the iPhone drop the picture
  var AT_ONCE = 6;
  it.build = function (gl, list, tell) {
    var x = gl.getExtension('KHR_parallel_shader_compile'), todo = list.filter(function (l) { return l.n; }), busy = [], i = 0, done = 0;
    return new Promise(function (ok) {
      var step = function () {
        if (gl.isContextLost()) return ok();
        busy = busy.filter(function (b) {
          if (x && !o.getProgramParameter.call(gl, b[0], x.COMPLETION_STATUS_KHR)) return true;
          check(gl, b[0]); tidy(gl, b[0]); done++;
          if (!built.has(b[1])) built.set(b[1], []); built.get(b[1]).push(b[0]); it.ahead++;
          return false;
        });
        while (busy.length < (x ? AT_ONCE : 1) && i < todo.length) { var p = make(gl, todo[i]); if (p) busy.push([p, todo[i].k]); i++; }
        gl.flush(); tell(done / Math.max(1, todo.length));
        if (busy.length || i < todo.length) setTimeout(step, 8); else ok();
      };
      step();
    });
  };

  // The engine writes this extension into every shader, but Safari hasn't got it: without it the list is right for every browser.
  P.getExtension = function (n) { return /multiview/.test(n) ? null : o.getExtension.call(this, n); };
  P.getSupportedExtensions = function () { var l = o.getSupportedExtensions.call(this); return l && l.filter(function (n) { return !/multiview/.test(n); }); };

  // iPhones let a shader have this much, others more, and the engine writes its numbers by it: the iPhone's for all
  P.getParameter = function (w) { var v = o.getParameter.call(this, w); return w === gl2.MAX_UNIFORM_BLOCK_SIZE ? Math.min(v, 16384) : v; };

  // ---- what this phone needed that wasn't on the list: kept on the phone, and prepared like the rest from the next start on
  var db = null, tag = '';
  it.drew = [];                                    // for the records: short names of the ones drawn without having been prepared
  it.recall = function (version) {
    tag = version + ' ';
    var open = new Promise(function (ok) {
      try {
        var q = indexedDB.open('smtry-looks', 1);
        q.onupgradeneeded = function () { q.result.createObjectStore('look'); q.result.createObjectStore('drawn'); };
        q.onerror = function () { ok([]); };
        q.onsuccess = function () {
          db = q.result; var out = [], t = db.transaction(['look', 'drawn'], 'readwrite'), drawn = {};
          t.objectStore('drawn').openCursor().onsuccess = function (e) {
            var c = e.target.result; if (!c) return;
            if (c.key.indexOf(tag) === 0) drawn[c.key.slice(tag.length)] = c.value; else c.delete(); c.continue(); };
          t.objectStore('look').openCursor().onsuccess = function (e) {
            var c = e.target.result; if (!c) return;
            if (c.key.indexOf(tag) === 0) out.push(c.value); else c.delete(); c.continue(); };
          t.oncomplete = function () { ok([out, drawn]); }; t.onerror = t.onabort = function () { ok([]); };
        };
      } catch (e) { ok([]); }
    });
    // it may never answer (Safari does that now and then): the game doesn't wait for it
    return Promise.race([open, new Promise(function (ok) { setTimeout(function () { ok([]); }, 2000); })]);
  };
  // the list that came with the game plus what this phone kept
  it.join = function (list, kept) {
    var mine = kept[0] || [], drawn = kept[1] || {};
    it.learn(list);
    var more = mine.filter(function (l) { return !about.has(l.k); }).map(function (l) {
      return { v: function () { return l.v; }, f: function () { return l.f; }, b: l.b, t: l.t, u: l.u, bl: l.bl, n: 0 }; });
    if (more.length) { it.learn(more); it.known = list; }
    var all = list.concat(more), seen = {};
    all.forEach(function (l) { if (!l.n && drawn[l.k] && !seen[l.k] && it.kept < MOST) { l.n = 1; seen[l.k] = 1; it.kept++; } });
    return all;
  };
  it.kept = 0;
  var MOST = 150;                                  // so what's kept never fills the phone's graphics memory
  // the phone shut the graphics off: start small again next time
  it.forget = function () { if (!db) return; try { var t = db.transaction(['look', 'drawn'], 'readwrite'); t.objectStore('look').clear(); t.objectStore('drawn').clear(); } catch (e) {} db = null; };
  var put = function (store, k, v) { if (!db) return; try { db.transaction(store, 'readwrite').objectStore(store).put(v, tag + k); } catch (e) {} };

  // ---- what the game sees ----
  P.createShader = function (t) { return { _type: t, _src: '', _k: '' }; };
  P.shaderSource = function (s, src) { s._src = src; s._k = s._type + print(src); };
  P.compileShader = function () {};
  P.deleteShader = function () {};
  P.isShader = function (s) { return !!s; };
  P.getShaderParameter = function (s, w) { return w === gl2.SHADER_TYPE ? s._type : w === gl2.COMPILE_STATUS ? true : w === gl2.DELETE_STATUS ? false : o.getShaderParameter.call(this, s, w); };
  P.getShaderInfoLog = function () { return ''; };
  P.getShaderSource = function (s) { return s._src; };
  P.createProgram = function () { return { _sh: [], _b: [], _t: null, _q: [], _real: null, _at: {}, _bl: {} }; };
  P.attachShader = function (p, s) { p._sh.push(s); };
  P.detachShader = function () {};
  P.bindAttribLocation = function (p, i, n) { p._b.push([i, n]); };
  P.transformFeedbackVaryings = function (p, v, m) { p._t = [Array.from(v), m]; };
  P.linkProgram = function (p) {
    var v, f; p._sh.forEach(function (s) { if (s._type === gl2.VERTEX_SHADER) v = s; else f = s; });
    p._k = keyOf(v._k, f._k, p._b, p._t); p._v = v._src; p._f = f._src; it.asked++;
    p._sh.forEach(function (s) { s._src = null; }); p._sh = null;
    p._about = about.get(p._k);
    if (!p._about) {
      it.late++; if (it.late === 5) it.odd = strange(p);
      var text = [p._v, p._f]; real(this, p);
      if (p._real && !p._bad) {
        p._about = ask(this, p._real);
        put('look', p._k, { k: p._k, v: text[0], f: text[1], b: p._b, t: p._t, u: p._about.u, bl: p._about.bl });
        about.set(p._k, p._about);
      }
    }
    if (it.keep) { p._note = { v: p._v, f: p._f, b: p._b, t: p._t, a: p._about, n: 0 }; it.list.push(p._note); }
  };
  // for the records: which lines of a look that isn't on the list are in none that are
  var strange = function (p) {
    if (!it.known) return 'no list';
    var all = new Set(); it.known.slice(0, 150).forEach(function (l) { (l.v() + '\n' + l.f()).split('\n').forEach(function (x) { all.add(x); }); });
    return (p._v + '\n' + p._f).split('\n').filter(function (x) { return !all.has(x); }).slice(0, 4).join(' / ').slice(0, 160) || 'same lines';
  };
  var ask = function (gl, r) {
    var u = [], b = [], i, n = o.getProgramParameter.call(gl, r, gl.ACTIVE_UNIFORMS) || 0, m = o.getProgramParameter.call(gl, r, gl.ACTIVE_UNIFORM_BLOCKS) || 0;
    for (i = 0; i < n; i++) { var x = o.getActiveUniform.call(gl, r, i); u.push([x.name, x.size, x.type]); }
    for (i = 0; i < m; i++) b.push(o.getActiveUniformBlockName.call(gl, r, i));
    return { u: u, bl: b };
  };
  // now it's needed
  var real = function (gl, p) {
    if (p._real) return p._real;
    var t = performance.now(), some = built.get(p._k), r = some && some.pop();
    if (r) { it.hit++; p._ready = true; }
    else {
      r = make(gl, { v: function () { return p._v; }, f: function () { return p._f; }, b: p._b, t: p._t });
      if (r) { if (!check(gl, r)) p._bad = true; tidy(gl, r); }
    }
    p._real = r; if (!it.keep) p._v = p._f = null;
    if (r) {
      var was = o.getParameter.call(gl, gl.CURRENT_PROGRAM);
      o.useProgram.call(gl, r);
      p._q.forEach(function (q) { q(r); });
      o.useProgram.call(gl, was);
    }
    p._q = null; it.stall += performance.now() - t;
    return r;
  };
  P.useProgram = function (p) { cur = p; if (!p || p._real) o.useProgram.call(this, p ? p._real : null); };
  P.deleteProgram = function (p) { if (p && p._real) o.deleteProgram.call(this, p._real); };
  P.isProgram = function (p) { return !!p; };
  P.validateProgram = function () {};
  P.getProgramInfoLog = function (p) { return p._real && p._bad ? o.getProgramInfoLog.call(this, p._real) : ''; };
  P.getProgramParameter = function (p, w) {
    if (w === gl2.LINK_STATUS) return !p._bad && !!(p._real || p._about);
    if (w === gl2.ACTIVE_UNIFORMS) return p._about ? p._about.u.length : 0;
    if (w === gl2.ACTIVE_UNIFORM_BLOCKS) return p._about ? p._about.bl.length : 0;
    return o.getProgramParameter.call(this, real(this, p), w);
  };
  P.getActiveUniform = function (p, i) { var a = p._about.u[i]; return { name: a[0], size: a[1], type: a[2] }; };
  P.getActiveUniformBlockName = function (p, i) { return p._about.bl[i]; };
  P.getActiveUniformBlockParameter = function (p, i, w) { return o.getActiveUniformBlockParameter.call(this, real(this, p), i, w); };
  P.getUniformBlockIndex = function (p, n) { var i = p._about ? p._about.bl.indexOf(n) : -1; return i < 0 ? gl2.INVALID_INDEX : i; };
  P.uniformBlockBinding = function (p, i, at) {
    var gl = this, n = p._about.bl[i], f = function (r) { o.uniformBlockBinding.call(gl, r, o.getUniformBlockIndex.call(gl, r, n), at); };
    if (p._real) f(p._real); else p._q.push(f);
  };
  P.getUniformLocation = function (p, n) {
    if (p._at[n] !== undefined) return p._at[n];
    var short = n.replace(/\[\d+\]$/, ''), there = p._about && p._about.u.some(function (u) { return u[0] === n || u[0].replace(/\[0\]$/, '') === short; });
    return p._at[n] = there ? { p: p, n: n, r: undefined } : null;
  };
  P.getAttribLocation = function (p, n) { return o.getAttribLocation.call(this, real(this, p), n); };
  Object.keys(o).filter(function (n) { return /^uniform(Matrix)?\d/.test(n); }).forEach(function (n) {
    var f = o[n];
    P[n] = function (l, a, b, c, d) {
      if (!l) return;
      var p = l.p, gl = this;
      if (p._real) {
        if (l.r === undefined) l.r = o.getUniformLocation.call(gl, p._real, l.n);
        switch (arguments.length) { case 2: f.call(gl, l.r, a); break; case 3: f.call(gl, l.r, a, b); break; case 4: f.call(gl, l.r, a, b, c); break; default: f.call(gl, l.r, a, b, c, d); }
        return;
      }
      if (!p._q) return;                           // it couldn't be built
      var args = Array.prototype.slice.call(arguments, 1);
      if (/v$/.test(n)) {                          // a piece of the game's memory: it will be something else by then
        var m = /Matrix/.test(n), j = m ? 1 : 0, from = args[j + 1] || 0, len = args[j + 2] || 0;
        var copy = args[j].slice(from, len ? from + len : undefined);
        args = m ? [args[0], copy] : [copy];
      }
      p._q.push(function (r) { l.r = o.getUniformLocation.call(gl, r, l.n); f.apply(gl, [l.r].concat(args)); });
    };
  });
  ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'beginTransformFeedback'].forEach(function (n) {
    var f = o[n];
    P[n] = function (a, b, c, d, e) {
      if (cur && !cur._drawn) {
        cur._drawn = true; it.drawn++; if (cur._note) { cur._note.n = it.drawn; }
        if (!cur._real) o.useProgram.call(this, real(this, cur));
        if (!cur._ready) { put('drawn', cur._k, 1); it.drew.push(print(cur._k).slice(0, 7)); }
      }
      switch (arguments.length) { case 1: return f.call(this, a); case 3: return f.call(this, a, b, c); case 4: return f.call(this, a, b, c, d); case 5: return f.call(this, a, b, c, d, e); default: return f.apply(this, arguments); }
    };
  });

  // for making the list (tests): every source once. pack_looks.py makes the file from it, unpack reads that.
  it.pack = function () {
    var src = [], at = new Map(), n = function (s) { if (!at.has(s)) { at.set(s, src.length); src.push(s); } return at.get(s); };
    return { src: src, all: it.list.map(function (l) { return [n(l.v), n(l.f), l.b, l.t, l.a.u, l.a.bl, l.n]; }) };
  };
  it.unpack = function (d) {
    var text = function (n) { return function () { return d.src[n].map(function (i) { return d.pieces[i]; }).join(''); }; };
    return d.all.map(function (a) { return { v: text(a[0]), f: text(a[1]), b: a[2], t: a[3], u: a[4], bl: a[5], n: a[6] }; });
  };
  return it;
})();
