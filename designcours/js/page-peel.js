/* ==========================================================================
   page-peel.js — full-window WebGL paper peel (with Canvas 2D fallback)

   A smooth conical two-arc curl, parameterised by a fold origin O, an inward
   unit vector u, its perpendicular v and a folded distance t from the chosen
   edge or corner.  Eight modes: TL/TR/BL/BR (diagonal corner peel) and
   L/R/T/B (whole edge peel).  The "Join us" button is rendered directly on
   Card 1's texture so it bends and curls with the sheet during the peel.

   Public API: window.pagePeel.setPeel({ corner, size, minSize }) / getPeel().
   ========================================================================== */

(function (global) {
  'use strict';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const easeInOutCubic = (t) =>
    t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  const getBackColor = () => [0.016, 0.216, 0.424]; // #04376C deep InovAI navy underside
  const LIGHT_Z = 0.85;
  const CAMERA = 1600;
  const RADIUS = 0;                           // full-viewport edge-to-edge sheet
  const CLEARANCE = 24;
  const TILT = 11 * Math.PI / 180;            // corner fold off the diagonal
  const FOLD_BOW = 0.055;                     // gentle curvature of the crease
  const THETA0 = 0.86 * Math.PI;              // primary curl bend (~155 deg)
  const THETA_MAX = 1.025 * Math.PI;          // relaxed turned-back angle (~184.5 deg)
  const OPEN_MS = 920;
  const CLOSE_MS = 820;

  const CORNERS = ['TL', 'TR', 'BL', 'BR'];
  const EDGES = ['L', 'R', 'T', 'B'];
  const MODES = CORNERS.concat(EDGES);

  /* ------------------------------ shaders ------------------------------- */

  const COMMON_FS_HEAD = `
    precision mediump float;
    uniform vec4 uCardLocal;
    uniform float uCardRadius;
    float cardSdf(vec2 p) {
      vec2 c = (uCardLocal.xy + uCardLocal.zw) * 0.5;
      vec2 h = (uCardLocal.zw - uCardLocal.xy) * 0.5;
      vec2 q = abs(p - c) - (h - vec2(uCardRadius));
      return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uCardRadius;
    }`;

  const PAPER_VS = `
    precision highp float;
    attribute vec2 aPos;
    attribute float aZ;
    attribute vec2 aUV;
    attribute vec3 aNormal;
    attribute vec2 aDist;
    uniform vec2 uResolution, uOffset, uCenter;
    uniform float uCamera;
    varying vec2 vUV;
    varying vec3 vNormal;
    varying vec2 vDist;
    varying vec2 vPage;
    void main() {
      float w = uCamera - aZ;
      vec2 p = uOffset + uCenter + (aPos - uCenter) * (uCamera / w);
      vec2 ndc = vec2(p.x / uResolution.x * 2.0 - 1.0,
                      1.0 - p.y / uResolution.y * 2.0);
      gl_Position = vec4(ndc * w, -aZ, w);
      vUV = aUV;
      vNormal = aNormal;
      vDist = aDist;
      vPage = aPos;
    }`;

  const PAPER_FS = COMMON_FS_HEAD + `
    precision mediump float;
    uniform sampler2D uTexture;
    uniform vec3 uBackColor;
    uniform float uPeel;
    uniform vec3 uLight;
    varying vec2 vUV;
    varying vec3 vNormal;
    varying vec2 vDist;
    varying vec2 vPage;
    void main() {
      vec2 matPos = vUV * uCardLocal.zw;
      if (uCardRadius > 0.0) {
        float sdf = cardSdf(matPos);
        if (sdf > 0.75) discard;
      }

      vec3 N = normalize(vNormal);
      float facing = N.z;
      float front = smoothstep(-0.04, 0.04, facing);
      float back = 1.0 - front;
      vec3 Nface = normalize(mix(-N, N, front));

      vec3 ink = texture2D(uTexture, vUV).rgb;
      float grain = sin(matPos.x * 0.45) * sin(matPos.y * 0.45) * 0.0025;
      vec3 paperBack = uBackColor + vec3(grain);
      vec3 base = mix(paperBack, ink, front);

      vec3 L = normalize(uLight);
      float diffuse = max(dot(Nface, L), 0.0);
      vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
      float spec = pow(max(dot(Nface, H), 0.0), 22.0);

      // Sculpted satin curl modeling on the graphite underside and subtle
      // trough occlusion on the front curve (including the curling button).
      float frontShade = 0.88 + 0.12 * diffuse + 0.03 * spec;
      float creaseAO = 1.0 - 0.14 * exp(-vDist.x / 20.0) * smoothstep(0.0, 10.0, vDist.x) * uPeel;
      float backShade = 0.72 + 0.34 * diffuse;
      float shade = mix(backShade, frontShade * creaseAO, front);

      vec3 color = base * shade + vec3(0.095 * spec * back);

      float edgeRim = (1.0 - smoothstep(0.0, 2.0, vDist.y)) * back * step(0.002, uPeel);
      color = mix(color, color + vec3(0.14), edgeRim * 0.70);

      color = clamp(color, 0.0, 1.0);
      gl_FragColor = vec4(color, 1.0);
    }`;

  const CARD2_SHADOW_VS = `
    precision highp float;
    attribute vec2 aPos;
    uniform vec2 uResolution, uOffset;
    varying vec2 vPage;
    void main() {
      vec2 p = uOffset + aPos;
      vec2 ndc = vec2(p.x / uResolution.x * 2.0 - 1.0,
                      1.0 - p.y / uResolution.y * 2.0);
      gl_Position = vec4(ndc, 0.0, 1.0);
      vPage = aPos;
    }`;

  const CARD2_SHADOW_FS = COMMON_FS_HEAD + `
    precision mediump float;
    uniform vec2 uOrigin, uU, uV;
    uniform float uQBow, uBow, uT, uRBase, uPeel;
    uniform vec2 uLightXY;
    uniform vec3 uShadowColor;
    varying vec2 vPage;
    void main() {
      vec2 shifted = vPage - uLightXY * (uRBase * 0.38 * uPeel);
      float s = dot(shifted - uOrigin, uU);
      float q = dot(shifted - uOrigin, uV);
      float k = clamp(abs(q) / uQBow, 0.0, 1.0);
      float tq = uT * (1.0 - uBow * k * k);
      float d = tq - s;

      float s0 = dot(vPage - uOrigin, uU);
      float q0 = dot(vPage - uOrigin, uV);
      float k0 = clamp(abs(q0) / uQBow, 0.0, 1.0);
      float d0 = uT * (1.0 - uBow * k0 * k0) - s0;
      if (d0 <= 0.0) discard;

      float dist = max(d, 0.0);
      float umbra = exp(-dist / (12.0 + uRBase * 0.28)) * 0.34;
      float penumbra = exp(-dist / (44.0 + uRBase * 1.10)) * 0.16;
      float peelFade = smoothstep(0.0, 0.14, uPeel);
      float a = (umbra + penumbra) * peelFade;
      gl_FragColor = vec4(uShadowColor * a, a);
    }`;

  const FLAP_SHADOW_VS = `
    precision highp float;
    attribute vec2 aPos;
    attribute float aZ;
    attribute float aFade;
    uniform vec2 uResolution, uOffset, uCenter;
    uniform float uCamera;
    varying float vFade;
    varying vec2 vPage;
    void main() {
      float w = uCamera - aZ;
      vec2 p = uOffset + uCenter + (aPos - uCenter) * (uCamera / w);
      vec2 ndc = vec2(p.x / uResolution.x * 2.0 - 1.0,
                      1.0 - p.y / uResolution.y * 2.0);
      gl_Position = vec4(ndc * w, -aZ, w);
      vFade = aFade;
      vPage = aPos;
    }`;

  const FLAP_SHADOW_FS = COMMON_FS_HEAD + `
    precision mediump float;
    uniform vec2 uOrigin, uU, uV;
    uniform float uQBow, uBow, uT, uPeel;
    uniform vec4 uColor;
    varying float vFade;
    varying vec2 vPage;
    void main() {
      float s = dot(vPage - uOrigin, uU);
      float q = dot(vPage - uOrigin, uV);
      float k = clamp(abs(q) / uQBow, 0.0, 1.0);
      float d = uT * (1.0 - uBow * k * k) - s;
      if (d > 0.0) discard;

      float a = uColor.a * vFade * smoothstep(0.0, 0.16, uPeel);
      if (a < 0.003) discard;
      gl_FragColor = vec4(uColor.rgb * a, a);
    }`;

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error('PagePeel shader: ' + gl.getShaderInfoLog(sh));
    }
    return sh;
  }

  function program(gl, vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('PagePeel program: ' + gl.getProgramInfoLog(p));
    }
    return p;
  }

  function locations(gl, p, names, isUniform) {
    const out = {};
    names.forEach((n) => {
      out[n] = isUniform ? gl.getUniformLocation(p, n) : gl.getAttribLocation(p, n);
    });
    return out;
  }

  function roundedRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, r);
    } else {
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
    }
    ctx.closePath();
  }

  /* ----------------------------- PagePeel ------------------------------- */

  class PagePeel {
    constructor(paper) {
      this.paper = paper;
      this.wrap = paper.closest('.paper-wrap') || paper.parentElement;
      this.canvas = this.wrap.querySelector('canvas');
      this.joinBtn = document.getElementById('joinBtn');
      this.sureBtn = document.getElementById('sureBtn');
      this.cardTwoCopy = document.getElementById('cardTwoCopy');
      this.textureCanvas = document.createElement('canvas');

      this.progress = 0;
      this.target = 0;
      this.startProgress = 0;
      this.animStart = 0;
      this.animDuration = OPEN_MS;
      this.raf = 0;
      this.busy = false;
      this.peeking = false;
      this.open = false;
      this.pendingPeel = null;
      this.spec = {
        corner: MODES.indexOf(this.wrap.dataset.corner) >= 0 ? this.wrap.dataset.corner : 'BR',
        size: this.wrap.dataset.size || 'auto',
        minSize: true
      };
      this.corner = this.spec.corner;
      this.sizeSpec = this.spec.size;
      this.minSize = true;
      this.overlapOk = true;
      this.radiusScale = 1;
      this.buttonRect = { left: 0, top: 0, right: 0, bottom: 0 };
      this.reducedMotion = Boolean(
        global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches
      );

      this.tick = this.tick.bind(this);
      this.measure = this.measure.bind(this);

      if (this.initGL()) {
        this.mode = 'webgl';
        this.supported = true;
      } else if (this.init2D()) {
        this.mode = '2d';
        this.supported = true;
      } else {
        this.supported = false;
        return;
      }

      this.wrap.classList.add('has-peel');
      this.bindEvents();
      this.measure();
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(() => {
          if (this.supported) {
            this.drawPageTexture();
            this.render();
          }
        });
      }
    }

    /* ---------------------------- WebGL setup --------------------------- */

    initGL() {
      const opts = { alpha: true, antialias: true, depth: true, premultipliedAlpha: true, preserveDrawingBuffer: true };
      const gl = this.canvas.getContext('webgl', opts) ||
                 this.canvas.getContext('experimental-webgl', opts);
      if (!gl) return false;
      this.gl = gl;

      try {
        this.paperProg = program(gl, PAPER_VS, PAPER_FS);
        this.card2ShadowProg = program(gl, CARD2_SHADOW_VS, CARD2_SHADOW_FS);
        this.flapShadowProg = program(gl, FLAP_SHADOW_VS, FLAP_SHADOW_FS);
      } catch (err) {
        console.warn('PagePeel: ' + err.message);
        this.gl = null;
        return false;
      }

      this.pU = locations(gl, this.paperProg,
        ['uResolution', 'uOffset', 'uCenter', 'uCamera', 'uCardLocal',
         'uCardRadius', 'uTexture', 'uBackColor', 'uPeel', 'uLight'], true);
      this.pA = locations(gl, this.paperProg,
        ['aPos', 'aZ', 'aUV', 'aNormal', 'aDist'], false);

      this.c2U = locations(gl, this.card2ShadowProg,
        ['uResolution', 'uOffset', 'uCardLocal', 'uCardRadius', 'uOrigin',
         'uU', 'uV', 'uQBow', 'uBow', 'uT', 'uRBase', 'uPeel', 'uLightXY', 'uShadowColor'], true);
      this.c2A = locations(gl, this.card2ShadowProg, ['aPos'], false);

      this.fsU = locations(gl, this.flapShadowProg,
        ['uResolution', 'uOffset', 'uCenter', 'uCamera', 'uCardLocal',
         'uCardRadius', 'uOrigin', 'uU', 'uV', 'uQBow', 'uBow', 'uT',
         'uPeel', 'uColor'], true);
      this.fsA = locations(gl, this.flapShadowProg, ['aPos', 'aZ', 'aFade'], false);

      this.nx = 92;
      this.ny = 92;
      this.count = (this.nx + 1) * (this.ny + 1);
      this.mainPos = new Float32Array(this.count * 3);
      this.mainUV = new Float32Array(this.count * 2);
      this.mainNorm = new Float32Array(this.count * 3);
      this.mainDist = new Float32Array(this.count * 2);
      this.shadowPos = new Float32Array(this.count * 3);
      this.shadowFade = new Float32Array(this.count);
      this.quadPos = new Float32Array(8);
      this.flatIndex = new Uint16Array(this.nx * this.ny * 6);
      this.flapTriZ = new Float32Array(this.nx * this.ny * 2);
      this.flapTriIdx = new Uint16Array(this.nx * this.ny * 6);
      this.flapIndex = new Uint16Array(this.nx * this.ny * 6);
      this.flatCount = 0;
      this.flapCount = 0;

      this.buffers = {};
      ['mainPos', 'mainUV', 'mainNorm', 'mainDist', 'shadowPos', 'shadowFade',
       'quadPos', 'quadIdx', 'flatIndex', 'flapIndex'].forEach((n) => {
        this.buffers[n] = gl.createBuffer();
      });

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.quadIdx);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2]), gl.STATIC_DRAW);

      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      return true;
    }

    init2D() {
      const ctx = this.canvas.getContext('2d');
      if (!ctx) return false;
      this.ctx = ctx;
      return true;
    }

    /* -------------------------- public API ------------------------------ */

    getPeel() {
      return {
        corner: this.corner,
        size: this.sizeSpec,
        minSize: this.minSize
      };
    }

    setPeel(options) {
      if (!options) return this.getPeel();
      const corner = MODES.indexOf(options.corner) >= 0 ? options.corner : this.corner;
      const size = options.size !== undefined ? options.size : this.sizeSpec;
      const minSize = options.minSize !== false;
      if (corner === this.corner &&
          String(size) === String(this.sizeSpec) && minSize === this.minSize) {
        return this.getPeel();
      }
      const next = { corner, size, minSize };
      if (this.peeking) {
        if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
        this.peeking = false;
        this.busy = false;
        this.progress = 0;
      }
      if (this.open || this.busy) {
        this.pendingPeel = next;
        if (!this.busy || this.target === 1) this.close();
        return this.getPeel();
      }
      this.applyPeel(next);
      return this.getPeel();
    }

    applyPeel(spec) {
      this.corner = spec.corner;
      this.sizeSpec = spec.size;
      this.minSize = spec.minSize;
      this.computeFrame();
      this.placeButtons();
      this.buttonRect = this.rectOf(this.sureBtn);
      const bw = this.buttonRect.right - this.buttonRect.left;
      const bh = this.buttonRect.bottom - this.buttonRect.top;
      this.joinBtn.style.width = bw + 'px';
      this.joinBtn.style.height = bh + 'px';
      this.placeCardTwoCopy();
      this.copyRect = this.cardTwoCopy ? this.rectOf(this.cardTwoCopy) : null;
      this.resolveSize();
      this.placeCardTwoCopy();
      this.drawPageTexture();
      this.render();
    }

    /* ---------------------- parameterised fold frame -------------------- */

    isCorner() { return CORNERS.indexOf(this.corner) >= 0; }

    computeFrame() {
      const W = this.W, H = this.H;
      const c = this.corner;
      if (CORNERS.indexOf(c) >= 0) {
        const sx = c.charAt(1) === 'R' ? -1 : 1;
        const sy = c.charAt(0) === 'B' ? -1 : 1;
        const ux = sx * Math.SQRT1_2, uy = sy * Math.SQRT1_2;
        const sign = (sx === sy) ? -1 : 1;
        const ang = sign * TILT;
        const co = Math.cos(ang), si = Math.sin(ang);
        this.origin = {
          x: c.charAt(1) === 'R' ? W : 0,
          y: c.charAt(0) === 'B' ? H : 0
        };
        this.u = { x: ux * co - uy * si, y: ux * si + uy * co };
      } else if (c === 'L') {
        this.origin = { x: 0, y: H / 2 }; this.u = { x: 1, y: 0 };
      } else if (c === 'R') {
        this.origin = { x: W, y: H / 2 }; this.u = { x: -1, y: 0 };
      } else if (c === 'T') {
        this.origin = { x: W / 2, y: 0 }; this.u = { x: 0, y: 1 };
      } else {
        this.origin = { x: W / 2, y: H }; this.u = { x: 0, y: -1 };
      }
      this.v = { x: -this.u.y, y: this.u.x };
      const corners = [[0, 0], [W, 0], [0, H], [W, H]];
      let qMax = 1;
      corners.forEach((p) => {
        const q = Math.abs((p[0] - this.origin.x) * this.v.x +
                           (p[1] - this.origin.y) * this.v.y);
        if (q > qMax) qMax = q;
      });
      this.qMax = qMax;
      // Scale crease bow & radius taper to the local fold span so widescreen
      // full-window viewports still get a crisp conical corner curl.
      this.qBow = this.isCorner()
        ? Math.min(qMax, Math.max(260, Math.min(W, H) * 0.52))
        : qMax;
    }

    setRadii(t) {
      const maxCap = Math.min(this.W, this.H) * 0.115;
      const base = Math.min(t / (2.05 * Math.PI), maxCap) * this.radiusScale;
      this.rBase = Math.max(10, base);
      this.rMin = this.rBase * (this.isCorner() ? 0.84 : 0.94);
      this.rMax = this.rBase * (this.isCorner() ? 1.22 : 1.08);
    }

    radiusAt(q) {
      const k = clamp(Math.abs(q) / this.qBow, 0, 1);
      return lerp(this.rMin, this.rMax, k * k);
    }

    tAt(q, t) {
      const k = clamp(Math.abs(q) / this.qBow, 0, 1);
      return t * (1 - FOLD_BOW * k * k);
    }

    surface(x, y, t, progress) {
      const s = this.sOf(x, y);
      const q = this.qOf(x, y);
      const d = this.tAt(q, t) - s;
      if (d <= 0) return { x, y, z: 0, d: 0, q, r: 0, ang: 0 };

      const rTarget = this.radiusAt(q);
      const softScale = lerp(2.25, 1.0, smoothstep(0, 0.45, progress));
      const r = Math.max(0.5, rTarget * softScale);
      const d0 = r * THETA0;

      let ang, adv, z;
      if (d <= d0) {
        ang = d / r;
        adv = d - r * Math.sin(ang);
        z = r * (1 - Math.cos(ang));
      } else {
        const dRemMax = Math.max(1, this.tAt(q, this.t) - rTarget * THETA0);
        const r2 = Math.max(r * 3.8, dRemMax / (THETA_MAX - THETA0));
        ang = Math.min(Math.PI * 1.12, THETA0 + (d - d0) / r2);
        const adv0 = d0 - r * Math.sin(THETA0);
        const z0 = r * (1 - Math.cos(THETA0));
        adv = adv0 + (d - d0) - r2 * (Math.sin(ang) - Math.sin(THETA0));
        z = z0 + r2 * (Math.cos(THETA0) - Math.cos(ang));
      }

      return {
        x: x + this.u.x * adv,
        y: y + this.u.y * adv,
        z, d, q, r, ang
      };
    }

    sOf(x, y) {
      return (x - this.origin.x) * this.u.x + (y - this.origin.y) * this.u.y;
    }

    qOf(x, y) {
      return (x - this.origin.x) * this.v.x + (y - this.origin.y) * this.v.y;
    }

    rectOf(el) {
      const a = el.getBoundingClientRect();
      const b = this.paper.getBoundingClientRect();
      return { left: a.left - b.left, top: a.top - b.top,
               right: a.right - b.left, bottom: a.bottom - b.top };
    }

    neededT() {
      const b = this.buttonRect;
      const pts = [[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]];
      if (this.copyRect) {
        const cr = this.copyRect;
        pts.push([cr.left, cr.top], [cr.right, cr.top], [cr.left, cr.bottom], [cr.right, cr.bottom]);
      }
      let needed = 0;
      pts.forEach((p) => {
        const q = this.qOf(p[0], p[1]);
        const k = clamp(Math.abs(q) / this.qBow, 0, 1);
        needed = Math.max(needed,
          (this.sOf(p[0], p[1]) + CLEARANCE) / (1 - FOLD_BOW * k * k));
      });
      return needed;
    }

    resolveSize() {
      const needed = this.neededT();
      let t;
      const spec = this.sizeSpec;
      if (spec === 'auto' || spec === undefined || spec === null) {
        t = needed;
      } else if (typeof spec === 'number') {
        t = spec * Math.min(this.W, this.H);
      } else if (typeof spec === 'string' && /px$/.test(spec)) {
        t = parseFloat(spec);
      } else if (typeof spec === 'string' && !isNaN(parseFloat(spec))) {
        t = parseFloat(spec) * Math.min(this.W, this.H);
      } else {
        t = needed;
      }
      if (!isFinite(t)) t = needed;
      if (this.minSize !== false && t < needed) t = needed;
      this.t = t;
      this.radiusScale = 1;
      this.setRadii(t);

      const lx = -this.u.x * 0.36 - 0.24;
      const ly = -this.u.y * 0.36 - 0.30;
      const len = Math.hypot(lx, ly, LIGHT_Z);
      this.light = { x: lx / len, y: ly / len, z: LIGHT_Z / len };

      const maxT = Math.hypot(this.W, this.H) * 0.95;
      for (let i = 0; i < 240 && this.flapHitsButton(); i++) {
        if (this.t < maxT) {
          this.t = Math.min(maxT, this.t + 2);
        } else {
          this.radiusScale *= 0.96;
        }
        this.setRadii(this.t);
      }
      this.overlapOk = !this.flapHitsButton();
      if (!this.overlapOk) {
        console.error('PagePeel: flap overlaps the "Are you sure?" button for ' +
                      this.corner + ' / ' + this.sizeSpec);
      }
    }

    placeButtons() {
      const c = this.corner;
      const pad = Math.round(clamp(Math.min(this.W, this.H) * 0.044, 24, 48)) + 'px';

      const set = (el) => {
        el.style.left = el.style.right = el.style.top = el.style.bottom = 'auto';
        el.style.transform = '';
        if (CORNERS.indexOf(c) >= 0) {
          if (c.charAt(1) === 'R') el.style.right = pad; else el.style.left = pad;
          if (c.charAt(0) === 'B') el.style.bottom = pad; else el.style.top = pad;
        } else if (c === 'L' || c === 'R') {
          if (c === 'R') el.style.right = pad; else el.style.left = pad;
          el.style.top = '50%';
          el.style.transform = 'translateY(-50%)';
        } else {
          if (c === 'B') el.style.bottom = pad; else el.style.top = pad;
          el.style.left = '50%';
          el.style.transform = 'translateX(-50%)';
        }
      };
      set(this.sureBtn);
      set(this.joinBtn);
    }

    placeCardTwoCopy() {
      const el = this.cardTwoCopy;
      if (!el) return;
      const b = this.buttonRect;
      const bw = b.right - b.left;
      el.style.width = bw + 'px';
      el.style.left = '0px';
      el.style.top = '0px';
      const w = el.offsetWidth || bw, h = el.offsetHeight || 40;
      const c = this.corner;

      const atTop = (c === 'TL' || c === 'TR' || c === 'T');
      const left = clamp(b.left, 10, Math.max(10, this.W - w - 10));
      const top = atTop
        ? clamp(b.bottom + 12, 10, Math.max(10, this.H - h - 10))
        : clamp(b.top - 12 - h, 10, Math.max(10, this.H - h - 10));
      el.style.left = left + 'px';
      el.style.top = top + 'px';
    }

    flapHitsButton() {
      const b = this.buttonRect, W = this.W, H = this.H;
      const sx = 64, sy = 64;
      for (let j = 0; j <= sy; j++) {
        const py = H * j / sy;
        for (let i = 0; i <= sx; i++) {
          const px = W * i / sx;
          const sp = this.surface(px, py, this.t, 1);
          if (sp.d <= 0) continue;
          const sc = CAMERA / (CAMERA - sp.z);
          const vx = W / 2 + (sp.x - W / 2) * sc;
          const vy = H / 2 + (sp.y - H / 2) * sc;
          if (vx >= b.left - CLEARANCE && vx <= b.right + CLEARANCE &&
              vy >= b.top - CLEARANCE && vy <= b.bottom + CLEARANCE) return true;
        }
      }
      return false;
    }

    /* -------------------------- page texture ---------------------------- */

    drawPageTexture() {
      const scale = Math.min(global.devicePixelRatio || 1, 2);
      const c = this.textureCanvas;
      c.width = Math.max(1, Math.round(this.W * scale));
      c.height = Math.max(1, Math.round(this.H * scale));
      const g = c.getContext('2d');
      g.setTransform(scale, 0, 0, scale, 0, 0);
      const W = this.W, H = this.H;
      const pad = clamp(Math.min(W, H) * 0.065, 24, 72);
      const sans = '"Montserrat", ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

      const theme = {
        bg: ['#F8FCFB', '#F4F7FA', '#EAF3FB'],
        ink: '#00214A',
        muted: 'rgba(0, 40, 80, 0.62)',
        accent: '#00A8C8',
        btnStops: ['#00214A', '#04376C', '#2581C4'],
        btnFg: '#FFFFFF',
        btnShadow: 'rgba(0, 33, 74, 0.26)'
      };

      // Light InovAI base gradient matching index.html (.bg-art)
      const bg = g.createLinearGradient(0, 0, W * 0.35, H);
      bg.addColorStop(0, theme.bg[0]);
      bg.addColorStop(0.48, theme.bg[1]);
      bg.addColorStop(1, theme.bg[2]);
      g.fillStyle = bg;
      g.fillRect(0, 0, W, H);

      // Ambient cyan and blue radial glows
      const span = Math.max(W, H);
      const paintGlow = (cx, cy, r, rgba) => {
        const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
        grad.addColorStop(0, rgba);
        grad.addColorStop(0.62, 'rgba(244, 247, 250, 0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, W, H);
      };
      paintGlow(W * 0.08, -H * 0.12, span * 0.72, 'rgba(0, 168, 200, 0.22)');
      paintGlow(W * 1.02, H * 0.02, span * 0.68, 'rgba(37, 129, 196, 0.24)');
      paintGlow(W * 0.50, H * 1.12, span * 0.64, 'rgba(1, 167, 189, 0.18)');
      paintGlow(W * 0.85, H * 0.88, span * 0.48, 'rgba(93, 202, 209, 0.14)');

      // Soft bottom wave
      g.save();
      g.beginPath();
      g.ellipse(W * 0.5, H * 1.08, W * 0.75, H * 0.42, 0, Math.PI, Math.PI * 2);
      g.closePath();
      const wave = g.createLinearGradient(0, H * 0.66, 0, H);
      wave.addColorStop(0, 'rgba(0, 168, 200, 0.07)');
      wave.addColorStop(1, 'rgba(37, 129, 196, 0.14)');
      g.fillStyle = wave;
      g.fill();
      g.restore();

      // Subtle engineering grid + cyan dots (masked around center-top)
      g.save();
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(4, 55, 108, 0.04)';
      const step = 38;
      for (let x = 0; x <= W; x += step) {
        g.beginPath();
        g.moveTo(x + 0.5, 0);
        g.lineTo(x + 0.5, H);
        g.stroke();
      }
      for (let y = 0; y <= H; y += step) {
        g.beginPath();
        g.moveTo(0, y + 0.5);
        g.lineTo(W, y + 0.5);
        g.stroke();
      }
      g.fillStyle = 'rgba(0, 168, 200, 0.10)';
      for (let x = 19; x < W; x += 19) {
        for (let y = 19; y < H; y += 19) {
          const dx = (x - W * 0.5) / (W * 0.55);
          const dy = (y - H * 0.30) / (H * 0.55);
          if (dx * dx + dy * dy > 0.9) continue;
          g.beginPath();
          g.arc(x, y, 1.3, 0, Math.PI * 2);
          g.fill();
        }
      }
      // Bottom-left decorative dot cluster
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          const dx = (i - 1.5) / 1.8;
          const dy = (j - 1.5) / 1.8;
          const fade = Math.max(0, 1 - Math.hypot(dx, dy));
          if (fade <= 0) continue;
          g.fillStyle = 'rgba(37, 129, 196, ' + (0.28 * fade).toFixed(3) + ')';
          g.beginPath();
          g.arc(36 + i * 21, H - 102 + j * 21, 2, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.restore();

      const hSize = clamp(Math.min(W, H) * 0.088, 38, 82);
      g.textBaseline = 'alphabetic';
      g.textAlign = 'left';
      g.font = '800 ' + hSize + 'px ' + sans;
      const hStart = Math.max(120 + hSize * 0.78, H * 0.28 + hSize * 0.5);
      g.fillStyle = theme.ink;
      g.fillText('Make things', pad, hStart);
      g.fillStyle = theme.accent;
      g.fillText('together.', pad, hStart + hSize * 1.01);

      const bodySize = clamp(Math.min(W, H) * 0.022, 14, 17);
      g.fillStyle = theme.muted;
      g.font = '600 ' + bodySize + 'px ' + sans;
      const maxWidth = Math.min(W - pad * 2, 460);
      const words = 'A collective for people who design, code, and ship what they make.';
      const lines = [];
      let line = '';
      words.split(' ').forEach((w) => {
        const test = line ? line + ' ' + w : w;
        if (g.measureText(test).width > maxWidth && line) {
          lines.push(line); line = w;
        } else { line = test; }
      });
      if (line) lines.push(line);
      const bodyStart = hStart + hSize * 1.01 + bodySize * 2.2;
      lines.forEach((l, i) => g.fillText(l, pad, bodyStart + i * bodySize * 1.55));

      // Bake the "JOIN US" gradient pill directly onto Card 1's surface
      // so the button physically bends and curls with the corner during peel.
      const b = this.buttonRect;
      const bw = b.right - b.left, bh = b.bottom - b.top;
      if (bw > 0 && bh > 0) {
        g.save();
        g.shadowColor = theme.btnShadow;
        g.shadowBlur = 24;
        g.shadowOffsetY = 10;
        const btnGrad = g.createLinearGradient(b.left, b.top, b.right, b.bottom);
        btnGrad.addColorStop(0, theme.btnStops[0]);
        btnGrad.addColorStop(0.45, theme.btnStops[1]);
        btnGrad.addColorStop(1, theme.btnStops[2]);
        g.fillStyle = btnGrad;
        roundedRectPath(g, b.left, b.top, bw, bh, bh / 2);
        g.fill();
        g.restore();

        g.save();
        g.fillStyle = theme.btnFg;
        g.font = '800 14px ' + sans;
        if ('letterSpacing' in g) g.letterSpacing = '2.2px';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('JOIN US', b.left + bw / 2, b.top + bh / 2 + 0.5);
        g.restore();
      }

      if (this.gl) {
        const gl = this.gl;
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      }
    }

    /* ---------------------------- measurement --------------------------- */

    measure() {
      if (!this.supported) return;
      const r = this.paper.getBoundingClientRect();
      if (!r.width || !r.height) return;
      this.W = r.width;
      this.H = r.height;

      const cr = this.canvas.getBoundingClientRect();
      this.cw = cr.width || this.W;
      this.ch = cr.height || this.H;
      this.ox = (this.cw - this.W) / 2;
      this.oy = (this.ch - this.H) / 2;
      const dpr = Math.min(global.devicePixelRatio || 1, 2);
      this.canvas.width = Math.max(1, Math.round(this.cw * dpr));
      this.canvas.height = Math.max(1, Math.round(this.ch * dpr));
      this.dpr = dpr;

      if (this.gl) {
        for (let j = 0; j <= this.ny; j++) {
          for (let i = 0; i <= this.nx; i++) {
            const k = (j * (this.nx + 1) + i) * 2;
            this.mainUV[k] = i / this.nx;
            this.mainUV[k + 1] = j / this.ny;
          }
        }
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers.mainUV);
        this.gl.bufferData(this.gl.ARRAY_BUFFER, this.mainUV, this.gl.STATIC_DRAW);

        this.quadPos.set([0, 0, this.W, 0, 0, this.H, this.W, this.H]);
        this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.buffers.quadPos);
        this.gl.bufferData(this.gl.ARRAY_BUFFER, this.quadPos, this.gl.STATIC_DRAW);
      }

      this.applyPeel(this.spec);
    }

    /* ------------------------------ events ------------------------------ */

    bindEvents() {
      this.joinBtn.addEventListener('click', () => this.beginOpen());
      this.joinBtn.addEventListener('mouseenter', () => {
        if (this.open || (this.busy && !this.peeking) || this.reducedMotion) return;
        this.peeking = true;
        this.animateTo(0.035, 220);
      });
      this.joinBtn.addEventListener('mouseleave', () => {
        if (this.open || !this.peeking) return;
        this.animateTo(0, 200);
      });
      document.addEventListener('click', (e) => {
        if (this.open && e.target !== this.sureBtn && !this.sureBtn.contains(e.target)) {
          this.close();
        }
      });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && (this.open || (this.busy && !this.peeking))) this.close();
      });
      if ('ResizeObserver' in global) {
        this.ro = new ResizeObserver(this.measure);
        this.ro.observe(this.wrap);
      }
      global.addEventListener('resize', this.measure, { passive: true });
    }

    beginOpen() {
      if ((this.busy && !this.peeking) || this.open) return;
      this.peeking = false;
      this.busy = true;
      this.target = 1;
      this.joinBtn.disabled = true;
      this.joinBtn.tabIndex = -1;

      if (this.reducedMotion) {
        this.progress = 1;
        this.render();
        this.finish();
        return;
      }

      this.animateTo(1, OPEN_MS);
    }

    close() {
      if (!this.open && (!this.busy || this.peeking)) return;
      this.peeking = false;
      this.sureBtn.disabled = true;
      if (this.reducedMotion || this.progress <= 0.001) {
        if (this.raf) {
          cancelAnimationFrame(this.raf);
          this.raf = 0;
        }
        this.progress = 0;
        this.target = 0;
        this.render();
        this.finish();
        return;
      }
      this.animateTo(0, CLOSE_MS);
    }

    animateTo(target, duration) {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.target = target;
      this.startProgress = this.progress;
      this.animStart = performance.now();
      this.animDuration = duration;
      this.busy = true;
      this.raf = requestAnimationFrame(this.tick);
    }

    tick(now) {
      const t = clamp((now - this.animStart) / this.animDuration, 0, 1);
      this.progress = lerp(this.startProgress, this.target, easeInOutCubic(t));
      this.render();
      if (t < 1) {
        this.raf = requestAnimationFrame(this.tick);
        return;
      }
      this.raf = 0;
      this.progress = this.target;
      this.render();
      this.finish();
    }

    finish() {
      this.busy = false;
      if (this.peeking) {
        if (this.target === 0) this.peeking = false;
        return;
      }
      if (this.pendingPeel) {
        const next = this.pendingPeel;
        this.pendingPeel = null;
        this.progress = 0;
        this.applyPeel(next);
        this.open = false;
        this.sureBtn.disabled = true;
        this.joinBtn.disabled = false;
        this.joinBtn.tabIndex = 0;
        return;
      }
      if (this.target === 1) {
        this.open = true;
        this.sureBtn.disabled = false;
      } else {
        this.open = false;
        this.sureBtn.disabled = true;
        this.joinBtn.disabled = false;
        this.joinBtn.tabIndex = 0;
      }
    }

    /* ------------------------------ geometry ---------------------------- */

    buildGeometry() {
      const gl = this.gl;
      const p = this.progress;
      const W = this.W, H = this.H;
      const t = this.t * p;
      const P = this.mainPos, N = this.mainNorm, D = this.mainDist;
      const SP = this.shadowPos, SF = this.shadowFade;
      const lx = -this.light.x * 0.24, ly = -this.light.y * 0.24;
      const u = this.u;

      for (let j = 0; j <= this.ny; j++) {
        const py = H * j / this.ny;
        for (let i = 0; i <= this.nx; i++) {
          const px = W * i / this.nx;
          const k = j * (this.nx + 1) + i;
          const k3 = k * 3;
          const sp = this.surface(px, py, t, p);
          const d = sp.d, z = sp.z;

          D[k * 2] = d;
          D[k * 2 + 1] = Math.min(px, W - px, py, H - py);
          P[k3] = sp.x; P[k3 + 1] = sp.y; P[k3 + 2] = z;

          if (d > 0) {
            const fx = px + u.x * d, fy = py + u.y * d;
            const spread = 1 + 0.09 * clamp(z / 60, 0, 1.5);
            SP[k3] = fx + (sp.x - fx) * spread + lx * z + u.x * (0.06 * z);
            SP[k3 + 1] = fy + (sp.y - fy) * spread + ly * z + u.y * (0.06 * z);
            SP[k3 + 2] = 0.2;

            const edgeSoft = smoothstep(0, 14, D[k * 2 + 1]);
            const heightSoft = 1 / (1 + z * 0.008);
            SF[k] = smoothstep(0, 10, d) * edgeSoft * heightSoft;
          } else {
            SP[k3] = px; SP[k3 + 1] = py; SP[k3 + 2] = 0.2;
            SF[k] = 0;
          }
        }
      }

      for (let j = 0; j <= this.ny; j++) {
        const j0 = Math.max(0, j - 1), j1 = Math.min(this.ny, j + 1);
        for (let i = 0; i <= this.nx; i++) {
          const i0 = Math.max(0, i - 1), i1 = Math.min(this.nx, i + 1);
          const ia = (j * (this.nx + 1) + i1) * 3;
          const ib = (j * (this.nx + 1) + i0) * 3;
          const ic = (j1 * (this.nx + 1) + i) * 3;
          const id = (j0 * (this.nx + 1) + i) * 3;
          const dux = P[ia] - P[ib], duy = P[ia + 1] - P[ib + 1], duz = P[ia + 2] - P[ib + 2];
          const dvx = P[ic] - P[id], dvy = P[ic + 1] - P[id + 1], dvz = P[ic + 2] - P[id + 2];
          const nx = duy * dvz - duz * dvy;
          const ny = duz * dvx - dux * dvz;
          const nz = dux * dvy - duy * dvx;
          const len = Math.hypot(nx, ny, nz) || 1;
          const k3 = (j * (this.nx + 1) + i) * 3;
          N[k3] = nx / len;
          N[k3 + 1] = ny / len;
          N[k3 + 2] = nz / len;
        }
      }

      let nf = 0;
      let nt = 0;
      const TZ = this.flapTriZ, TI = this.flapTriIdx, FI = this.flatIndex;
      for (let j = 0; j < this.ny; j++) {
        for (let i = 0; i < this.nx; i++) {
          const a0 = j * (this.nx + 1) + i;
          const b0 = a0 + 1;
          const c0 = a0 + (this.nx + 1);
          const d0 = c0 + 1;
          if (D[a0 * 2] <= 0 && D[b0 * 2] <= 0 &&
              D[c0 * 2] <= 0 && D[d0 * 2] <= 0) {
            FI[nf++] = a0; FI[nf++] = b0; FI[nf++] = c0;
            FI[nf++] = b0; FI[nf++] = d0; FI[nf++] = c0;
            continue;
          }
          const z = (P[a0 * 3 + 2] + P[b0 * 3 + 2] +
                     P[c0 * 3 + 2] + P[d0 * 3 + 2]) * 0.25;
          TZ[nt] = z;
          TI[nt * 3] = a0; TI[nt * 3 + 1] = b0; TI[nt * 3 + 2] = c0;
          nt++;
          TZ[nt] = z;
          TI[nt * 3] = b0; TI[nt * 3 + 1] = d0; TI[nt * 3 + 2] = c0;
          nt++;
        }
      }
      this.flatCount = nf;

      const order = this.flapOrder || (this.flapOrder = []);
      order.length = nt;
      for (let i = 0; i < nt; i++) order[i] = i;
      order.sort((x, y) => TZ[x] - TZ[y]);
      for (let i = 0; i < nt; i++) {
        const src = order[i] * 3, dst = i * 3;
        this.flapIndex[dst] = TI[src];
        this.flapIndex[dst + 1] = TI[src + 1];
        this.flapIndex[dst + 2] = TI[src + 2];
      }
      this.flapCount = nt * 3;

      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainPos);
      gl.bufferData(gl.ARRAY_BUFFER, P, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainNorm);
      gl.bufferData(gl.ARRAY_BUFFER, N, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainDist);
      gl.bufferData(gl.ARRAY_BUFFER, D, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.shadowPos);
      gl.bufferData(gl.ARRAY_BUFFER, SP, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.shadowFade);
      gl.bufferData(gl.ARRAY_BUFFER, SF, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.flatIndex);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,
                    this.flatIndex.subarray(0, this.flatCount), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.flapIndex);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,
                    this.flapIndex.subarray(0, this.flapCount), gl.DYNAMIC_DRAW);
    }

    /* ------------------------------ rendering --------------------------- */

    setCommon(u) {
      const gl = this.gl;
      if (u.uResolution) gl.uniform2f(u.uResolution, this.cw, this.ch);
      if (u.uOffset) gl.uniform2f(u.uOffset, this.ox, this.oy);
      if (u.uCenter) gl.uniform2f(u.uCenter, this.W / 2, this.H / 2);
      if (u.uCamera) gl.uniform1f(u.uCamera, CAMERA);
      if (u.uCardLocal) gl.uniform4f(u.uCardLocal, 0, 0, this.W, this.H);
      if (u.uCardRadius) gl.uniform1f(u.uCardRadius, RADIUS);
    }

    disableAllAttributes() {
      const gl = this.gl;
      [this.pA, this.c2A, this.fsA].forEach((attrs) => {
        Object.keys(attrs).forEach((k) => {
          if (attrs[k] >= 0) gl.disableVertexAttribArray(attrs[k]);
        });
      });
    }

    bindPaperAttributes() {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainPos);
      gl.enableVertexAttribArray(this.pA.aPos);
      gl.vertexAttribPointer(this.pA.aPos, 2, gl.FLOAT, false, 12, 0);
      gl.enableVertexAttribArray(this.pA.aZ);
      gl.vertexAttribPointer(this.pA.aZ, 1, gl.FLOAT, false, 12, 8);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainUV);
      gl.enableVertexAttribArray(this.pA.aUV);
      gl.vertexAttribPointer(this.pA.aUV, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainNorm);
      gl.enableVertexAttribArray(this.pA.aNormal);
      gl.vertexAttribPointer(this.pA.aNormal, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.mainDist);
      gl.enableVertexAttribArray(this.pA.aDist);
      gl.vertexAttribPointer(this.pA.aDist, 2, gl.FLOAT, false, 0, 0);
    }

    render() {
      if (!this.supported) return;
      if (this.mode === '2d') {
        this.render2D();
        return;
      }
      const gl = this.gl;
      const p = this.progress;
      const tCur = this.t * p;
      this.buildGeometry();

      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      // 1. Cast shadow onto white Card 2 underneath the peeled opening
      if (p > 0.0015) {
        gl.disable(gl.DEPTH_TEST);
        gl.depthMask(false);
        this.disableAllAttributes();
        gl.useProgram(this.card2ShadowProg);
        this.setCommon(this.c2U);
        gl.uniform2f(this.c2U.uOrigin, this.origin.x, this.origin.y);
        gl.uniform2f(this.c2U.uU, this.u.x, this.u.y);
        gl.uniform2f(this.c2U.uV, this.v.x, this.v.y);
        gl.uniform1f(this.c2U.uQBow, this.qBow);
        gl.uniform1f(this.c2U.uBow, FOLD_BOW);
        gl.uniform1f(this.c2U.uT, tCur);
        gl.uniform1f(this.c2U.uRBase, this.rBase);
        gl.uniform1f(this.c2U.uPeel, p);
        gl.uniform2f(this.c2U.uLightXY, this.light.x, this.light.y);
        gl.uniform3f(this.c2U.uShadowColor, 0.0, 0.13, 0.29);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.quadPos);
        gl.enableVertexAttribArray(this.c2A.aPos);
        gl.vertexAttribPointer(this.c2A.aPos, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.quadIdx);
        gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
        gl.depthMask(true);
        gl.enable(gl.DEPTH_TEST);
      }

      // 2. Flat unpeeled black sheet
      this.disableAllAttributes();
      gl.useProgram(this.paperProg);
      this.setCommon(this.pU);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.uniform1i(this.pU.uTexture, 0);
      gl.uniform3fv(this.pU.uBackColor, getBackColor());
      gl.uniform1f(this.pU.uPeel, p);
      gl.uniform3f(this.pU.uLight, this.light.x, this.light.y, this.light.z);
      this.bindPaperAttributes();

      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      if (this.flatCount) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.flatIndex);
        gl.drawElements(gl.TRIANGLES, this.flatCount, gl.UNSIGNED_SHORT, 0);
      }

      // 3. Soft overhang shadow cast onto the flat black front of Card 1
      if (p > 0.0015 && this.flapCount) {
        gl.depthMask(false);
        this.disableAllAttributes();
        gl.useProgram(this.flapShadowProg);
        this.setCommon(this.fsU);
        gl.uniform2f(this.fsU.uOrigin, this.origin.x, this.origin.y);
        gl.uniform2f(this.fsU.uU, this.u.x, this.u.y);
        gl.uniform2f(this.fsU.uV, this.v.x, this.v.y);
        gl.uniform1f(this.fsU.uQBow, this.qBow);
        gl.uniform1f(this.fsU.uBow, FOLD_BOW);
        gl.uniform1f(this.fsU.uT, tCur);
        gl.uniform1f(this.fsU.uPeel, p);
        gl.uniform4f(this.fsU.uColor, 0.0, 0.0, 0.0, 0.42);

        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.shadowPos);
        gl.enableVertexAttribArray(this.fsA.aPos);
        gl.vertexAttribPointer(this.fsA.aPos, 2, gl.FLOAT, false, 12, 0);
        gl.enableVertexAttribArray(this.fsA.aZ);
        gl.vertexAttribPointer(this.fsA.aZ, 1, gl.FLOAT, false, 12, 8);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffers.shadowFade);
        gl.enableVertexAttribArray(this.fsA.aFade);
        gl.vertexAttribPointer(this.fsA.aFade, 1, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.flapIndex);
        gl.drawElements(gl.TRIANGLES, this.flapCount, gl.UNSIGNED_SHORT, 0);
        gl.depthMask(true);
      }

      // 4. Opaque curled flap (including curling "Join us" button) sorted back-to-front
      if (this.flapCount) {
        this.disableAllAttributes();
        gl.useProgram(this.paperProg);
        this.bindPaperAttributes();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.buffers.flapIndex);
        gl.drawElements(gl.TRIANGLES, this.flapCount, gl.UNSIGNED_SHORT, 0);
      }
    }

    /* --------------------------- Canvas 2D fallback --------------------- */

    drawTexturedTri(ctx, a, b, c) {
      const du1 = b.u - a.u, dv1 = b.v - a.v;
      const du2 = c.u - a.u, dv2 = c.v - a.v;
      const det = du1 * dv2 - du2 * dv1;
      if (Math.abs(det) < 1e-4) return;
      const mA = ((b.x - a.x) * dv2 - (c.x - a.x) * dv1) / det;
      const mB = ((b.y - a.y) * dv2 - (c.y - a.y) * dv1) / det;
      const mC = ((c.x - a.x) * du1 - (b.x - a.x) * du2) / det;
      const mD = ((c.y - a.y) * du1 - (b.y - a.y) * du2) / det;
      const mE = a.x - mA * a.u - mC * a.v;
      const mF = a.y - mB * a.u - mD * a.v;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineTo(c.x, c.y);
      ctx.closePath();
      ctx.clip();
      ctx.transform(mA, mB, mC, mD, mE, mF);
      ctx.drawImage(this.textureCanvas, 0, 0, this.W, this.H);
      ctx.restore();
    }

    render2D() {
      const ctx = this.ctx;
      const p = this.progress;
      const W = this.W, H = this.H;
      const tCur = this.t * p;

      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.cw, this.ch);
      ctx.translate(this.ox, this.oy);

      if (p <= 0.001) {
        ctx.drawImage(this.textureCanvas, 0, 0, W, H);
        ctx.restore();
        return;
      }

      // 1. Cast shadow onto white Card 2 along the crease
      ctx.save();
      const gradLen = 70 + this.rBase * 1.6;
      const midX = this.origin.x + this.u.x * tCur;
      const midY = this.origin.y + this.u.y * tCur;
      const shGrad = ctx.createLinearGradient(
        midX, midY,
        midX - this.u.x * gradLen - this.light.x * 20 * p,
        midY - this.u.y * gradLen - this.light.y * 20 * p
      );
      const shColor = '0, 33, 74';
      const a0 = 0.44 * smoothstep(0, 0.14, p);
      shGrad.addColorStop(0, 'rgba(' + shColor + ', ' + a0.toFixed(3) + ')');
      shGrad.addColorStop(0.16, 'rgba(' + shColor + ', ' + (a0 * 0.56).toFixed(3) + ')');
      shGrad.addColorStop(0.50, 'rgba(' + shColor + ', ' + (a0 * 0.20).toFixed(3) + ')');
      shGrad.addColorStop(1, 'rgba(' + shColor + ', 0)');
      ctx.fillStyle = shGrad;
      ctx.beginPath();
      const steps = 36;
      for (let i = 0; i <= steps; i++) {
        const q = lerp(-this.qMax, this.qMax, i / steps);
        const tq = this.tAt(q, tCur);
        const cx = this.origin.x + this.u.x * tq + this.v.x * q;
        const cy = this.origin.y + this.u.y * tq + this.v.y * q;
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      const far = Math.hypot(W, H) * 2;
      ctx.lineTo(this.origin.x - this.u.x * far + this.v.x * this.qMax,
                 this.origin.y - this.u.y * far + this.v.y * this.qMax);
      ctx.lineTo(this.origin.x - this.u.x * far - this.v.x * this.qMax,
                 this.origin.y - this.u.y * far - this.v.y * this.qMax);
      ctx.closePath();
      ctx.fill();
      ctx.restore();

      // Precompute curled flap strips parameterised along (q, d)
      const nq = 44, nd = 18;
      const cols = [];
      const clipS = (q) => {
        const bx = this.origin.x + this.v.x * q;
        const by = this.origin.y + this.v.y * q;
        let sMin = -1e6, sMax = 1e6;
        if (Math.abs(this.u.x) > 1e-6) {
          const a = -bx / this.u.x, b = (W - bx) / this.u.x;
          sMin = Math.max(sMin, Math.min(a, b));
          sMax = Math.min(sMax, Math.max(a, b));
        } else if (bx < 0 || bx > W) return null;
        if (Math.abs(this.u.y) > 1e-6) {
          const a = -by / this.u.y, b = (H - by) / this.u.y;
          sMin = Math.max(sMin, Math.min(a, b));
          sMax = Math.min(sMax, Math.max(a, b));
        } else if (by < 0 || by > H) return null;
        const sTop = Math.min(sMax, this.tAt(q, tCur));
        if (sTop <= sMin + 0.5) return null;
        return { bx, by, sMin, sTop };
      };

      for (let i = 0; i <= nq; i++) {
        const q = lerp(-this.qMax, this.qMax, i / nq);
        const seg = clipS(q);
        if (!seg) { cols.push(null); continue; }
        const col = [];
        for (let j = 0; j <= nd; j++) {
          const s = lerp(seg.sTop, seg.sMin, j / nd);
          const px = seg.bx + this.u.x * s;
          const py = seg.by + this.u.y * s;
          const sp = this.surface(px, py, tCur, p);
          const sc = CAMERA / (CAMERA - sp.z);
          col.push({
            x: W / 2 + (sp.x - W / 2) * sc,
            y: H / 2 + (sp.y - H / 2) * sc,
            u: px,
            v: py,
            z: sp.z,
            ang: sp.ang
          });
        }
        cols.push(col);
      }

      const quads = [];
      for (let i = 0; i < nq; i++) {
        const c0 = cols[i], c1 = cols[i + 1];
        if (!c0 || !c1) continue;
        for (let j = 0; j < nd; j++) {
          const a = c0[j], b = c1[j], c = c0[j + 1], d = c1[j + 1];
          quads.push({
            a, b, c, d,
            z: (a.z + b.z + c.z + d.z) * 0.25,
            ang: (a.ang + b.ang + c.ang + d.ang) * 0.25
          });
        }
      }
      quads.sort((q1, q2) => q1.z - q2.z);

      // 2. Unpeeled black Card 1 region + drop shadow cast by lifted flap
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const q = lerp(-this.qMax, this.qMax, i / steps);
        const tq = this.tAt(q, tCur);
        const cx = this.origin.x + this.u.x * tq + this.v.x * q;
        const cy = this.origin.y + this.u.y * tq + this.v.y * q;
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.lineTo(this.origin.x + this.u.x * far + this.v.x * this.qMax,
                 this.origin.y + this.u.y * far + this.v.y * this.qMax);
      ctx.lineTo(this.origin.x + this.u.x * far - this.v.x * this.qMax,
                 this.origin.y + this.u.y * far - this.v.y * this.qMax);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(this.textureCanvas, 0, 0, W, H);

      if (!this.flapMaskCanvas) this.flapMaskCanvas = document.createElement('canvas');
      const mc = this.flapMaskCanvas;
      const mw = Math.max(1, Math.round(W)), mh = Math.max(1, Math.round(H));
      if (mc.width !== mw || mc.height !== mh) { mc.width = mw; mc.height = mh; }
      const mg = mc.getContext('2d');
      mg.clearRect(0, 0, mw, mh);
      mg.fillStyle = '#000000';
      quads.forEach((q) => {
        if (q.ang < 0.25) return;
        mg.beginPath();
        mg.moveTo(q.a.x, q.a.y);
        mg.lineTo(q.b.x, q.b.y);
        mg.lineTo(q.d.x, q.d.y);
        mg.lineTo(q.c.x, q.c.y);
        mg.closePath();
        mg.fill();
      });
      ctx.save();
      ctx.globalAlpha = 0.36 * smoothstep(0, 0.16, p);
      if ('filter' in ctx) ctx.filter = 'blur(' + (8 + 12 * p).toFixed(1) + 'px)';
      ctx.drawImage(mc, -this.light.x * 16 * p, -this.light.y * 16 * p, W, H);
      ctx.restore();
      ctx.restore();

      // 3. Curled flap: textured front curve (including "Join us" button!) +
      //    sculpted matte graphite underside sorted back-to-front.
      quads.forEach((q) => {
        const isBack = q.ang > Math.PI * 0.5;
        if (!isBack) {
          this.drawTexturedTri(ctx, q.a, q.b, q.c);
          this.drawTexturedTri(ctx, q.b, q.d, q.c);
          const trough = 0.18 * Math.sin(q.ang);
          if (trough > 0.01) {
            ctx.fillStyle = 'rgba(0, 0, 0, ' + trough.toFixed(3) + ')';
            ctx.beginPath();
            ctx.moveTo(q.a.x, q.a.y);
            ctx.lineTo(q.b.x, q.b.y);
            ctx.lineTo(q.d.x, q.d.y);
            ctx.lineTo(q.c.x, q.c.y);
            ctx.closePath();
            ctx.fill();
          }
        } else {
          const ridge = Math.exp(-Math.pow((q.ang - Math.PI * 0.80) / 0.32, 2));
          const r = Math.round(4 + 20 * ridge);
          const gr = Math.round(55 + 34 * ridge);
          const b = Math.round(108 + 40 * ridge);
          ctx.fillStyle = 'rgb(' + r + ',' + gr + ',' + b + ')';
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.moveTo(q.a.x, q.a.y);
          ctx.lineTo(q.b.x, q.b.y);
          ctx.lineTo(q.d.x, q.d.y);
          ctx.lineTo(q.c.x, q.c.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      });

      ctx.restore();
    }

    destroy() {
      if (this.raf) cancelAnimationFrame(this.raf);
      if (this.ro) this.ro.disconnect();
      global.removeEventListener('resize', this.measure);
    }
  }

  global.PagePeel = PagePeel;

  function init() {
    const paper = document.getElementById('paper');
    if (paper) global.pagePeel = new PagePeel(paper);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
