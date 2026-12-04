// Motor WebGL2: escena trazada a resolución adaptativa en un buffer HDR + bloom + composición.
import { VERT, SCENE, DOWN, UP, COMPOSITE } from './shaders.js';

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
}
function program(gl, fsSrc) {
  const p = gl.createProgram();
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  gl.attachShader(p, vs); gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.linkProgram(p);
  return { p, vs, fs, u: {} };
}
function finish(gl, prog) {
  if (!gl.getProgramParameter(prog.p, gl.LINK_STATUS)) {
    const log = gl.getShaderInfoLog(prog.fs) || gl.getProgramInfoLog(prog.p);
    throw new Error('Shader: ' + log);
  }
  const n = gl.getProgramParameter(prog.p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(prog.p, i);
    prog.u[info.name] = gl.getUniformLocation(prog.p, info.name);
  }
  return prog;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL2 no disponible');
    this.gl = gl;
    this.float = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    gl.getExtension('OES_texture_float_linear');

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.progs = {
      scene: program(gl, SCENE), down: program(gl, DOWN), up: program(gl, UP), comp: program(gl, COMPOSITE),
    };
    this.scale = 0.6;   // fracción de la resolución de pantalla usada por el trazador
    this.levels = [];
    this.w = this.h = 0;
  }

  // Compilación no bloqueante cuando el navegador lo permite.
  ready() {
    const gl = this.gl;
    return new Promise((res, rej) => {
      const check = () => {
        const done = !this.parallel || Object.values(this.progs).every((p) => gl.getProgramParameter(p.p, this.parallel.COMPLETION_STATUS_KHR));
        if (!done) return requestAnimationFrame(check);
        try { for (const k in this.progs) finish(gl, this.progs[k]); res(); } catch (e) { rej(e); }
      };
      check();
    });
  }

  target(w, h) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }
  free(t) { if (t) { this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fb); } }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(this.canvas.clientWidth * dpr), ch = Math.round(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; }
    const w = Math.max(64, Math.round(cw * this.scale)), h = Math.max(64, Math.round(ch * this.scale));
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    this.free(this.sceneT); this.levels.forEach((l) => this.free(l));
    this.sceneT = this.target(w, h);
    this.levels = [];
    let lw = w, lh = h;
    for (let i = 0; i < 6; i++) {
      lw = Math.max(1, lw >> 1); lh = Math.max(1, lh >> 1);
      this.levels.push(this.target(lw, lh));
      if (lw < 4 || lh < 4) break;
    }
  }

  draw(s) {
    const gl = this.gl;
    this.resize();
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);

    // 1) trazado de rayos
    let P = this.progs.scene;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneT.fb);
    gl.viewport(0, 0, this.w, this.h);
    gl.uniform2f(P.u.uRes, this.w, this.h);
    gl.uniform1f(P.u.uTime, s.time);
    gl.uniform1f(P.u.uDiskTime, s.diskTime);
    gl.uniform3fv(P.u.uCamPos, s.camPos);
    gl.uniformMatrix3fv(P.u.uCamRot, false, s.camRot);
    gl.uniform1f(P.u.uTanFov, s.tanFov);
    gl.uniform2f(P.u.uShift, s.shift[0], s.shift[1]);
    gl.uniform1f(P.u.uLensing, s.lensing);
    gl.uniform1f(P.u.uDoppler, s.doppler);
    gl.uniform1f(P.u.uCamR, s.camR);
    gl.uniform1f(P.u.uDiskGain, s.diskGain);
    gl.uniform1i(P.u.uSteps, s.steps);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2) bloom: descenso
    P = this.progs.down;
    gl.useProgram(P.p);
    let src = this.sceneT;
    this.levels.forEach((L, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, L.fb);
      gl.viewport(0, 0, L.w, L.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(P.u.uTex, 0);
      gl.uniform2f(P.u.uTexel, 1 / src.w, 1 / src.h);
      gl.uniform1f(P.u.uFirst, i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      src = L;
    });
    // 3) bloom: ascenso aditivo
    P = this.progs.up;
    gl.useProgram(P.p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = this.levels.length - 1; i > 0; i--) {
      const from = this.levels[i], to = this.levels[i - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fb);
      gl.viewport(0, 0, to.w, to.h);
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      gl.uniform1i(P.u.uTex, 0);
      gl.uniform2f(P.u.uTexel, 1 / from.w, 1 / from.h);
      gl.uniform1f(P.u.uRadius, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);

    // 4) composición final a pantalla
    P = this.progs.comp;
    gl.useProgram(P.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneT.tex);
    gl.uniform1i(P.u.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.levels[0].tex);
    gl.uniform1i(P.u.uBloom, 1);
    gl.uniform1f(P.u.uBloomK, s.bloom / this.levels.length);
    gl.uniform1f(P.u.uExposure, s.exposure);
    gl.uniform1f(P.u.uTime, s.time);
    gl.uniform1f(P.u.uFade, s.fade);
    gl.uniform2f(P.u.uRes, this.canvas.width, this.canvas.height);
    gl.uniform1f(P.u.uAberr, s.aberr);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }
}
