import { Camera, OrbitControls, orbit, zoom } from '@barocss/gpu/viewer';
import type { ExchangePreview } from './exchangePreview';

const vertex = `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
uniform mat4 viewProjection;
out vec3 shadeNormal;
void main() {
  shadeNormal = normal;
  vec4 clip = viewProjection * vec4(position, 1.0);
  // The common camera uses reversed [0,1] depth. WebGL clips at [-w,w].
  gl_Position = vec4(clip.xy, 2.0 * clip.z - clip.w, clip.w);
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 shadeNormal;
out vec4 color;
void main() {
  vec3 n = normalize(shadeNormal) * (gl_FrontFacing ? 1.0 : -1.0);
  float light = 0.42 + 0.5 * max(dot(n, normalize(vec3(0.35, -0.6, 0.72))), 0.0)
    + 0.08 * max(n.z, 0.0);
  color = vec4(vec3(0.56, 0.75, 0.85) * light, 1.0);
}`;

type GL = WebGL2RenderingContext;

function createResources(gl: GL, positions: Float32Array, normals: Float32Array, indices: Uint32Array) {
  const program = gl.createProgram();
  const vao = gl.createVertexArray();
  const shaders: WebGLShader[] = [];
  const buffers: WebGLBuffer[] = [];
  const dispose = () => {
    for (const shader of shaders.splice(0)) gl.deleteShader(shader);
    for (const buffer of buffers.splice(0)) gl.deleteBuffer(buffer);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(program);
  };
  try {
    if (!program || !vao) throw new Error('WebGL2 could not allocate preview resources.');
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error('WebGL2 could not allocate a preview shader.');
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('WebGL2 preview shader could not compile.');
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('WebGL2 preview shader could not link.');
    for (const shader of shaders.splice(0)) { gl.detachShader(program, shader); gl.deleteShader(shader); }
    const viewProjection = gl.getUniformLocation(program, 'viewProjection');
    if (!viewProjection) throw new Error('WebGL2 preview camera uniform is unavailable.');
    gl.bindVertexArray(vao);
    const upload = (target: number, data: Float32Array | Uint32Array) => {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('WebGL2 could not allocate a preview buffer.');
      buffers.push(buffer);
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
    };
    for (const [slot, data] of [positions, normals].entries()) {
      upload(gl.ARRAY_BUFFER, data);
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, 3, gl.FLOAT, false, 0, 0);
    }
    upload(gl.ELEMENT_ARRAY_BUFFER, indices);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('WebGL2 could not upload the preview mesh.');
    return { program, vao, viewProjection, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

export interface WebGL2ExchangeViewport {
  mount(host: HTMLElement, onState: (message: string | null) => void): void;
  dispose(): void;
}

/** Prepare a bounded, display-only mesh on its own canvas before replacing the accepted document. */
export function prepareWebGL2ExchangeViewport(preview: ExchangePreview): WebGL2ExchangeViewport {
  // STEP/STL admission certifies exactly one bounded display mesh, not editable topology.
  const body = preview.meshes.bodies[0];
  const bounds: { min: [number, number, number]; max: [number, number, number] } = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  const source = body.positions;
  for (let i = 0; i < source.length; i++) {
    const axis = i % 3;
    bounds.min[axis] = Math.min(bounds.min[axis], source[i]);
    bounds.max[axis] = Math.max(bounds.max[axis], source[i]);
  }
  const center = bounds.min.map((v, i) => (v + bounds.max[i]) / 2);
  const scale = Math.max(...preview.extent);
  if (!(scale > 0)) throw new Error('The preview mesh has no extent.');
  const positions = Float32Array.from(source, (v, i) => (v - center[i % 3]) / scale);
  for (let i = 0; i < 3; i++) {
    bounds.min[i] = (bounds.min[i] - center[i]) / scale;
    bounds.max[i] = (bounds.max[i] - center[i]) / scale;
  }

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  canvas.className = 'exchange-webgl2-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'WebGL2 display-only preview. Drag to orbit, scroll to zoom, or press F to fit.');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true });
  if (!gl) throw new Error('STEP/STL preview requires WebGPU or WebGL2.');
  let resources: ReturnType<typeof createResources> | null = null;
  let controls: OrbitControls | null = null;
  let observer: ResizeObserver | null = null;
  let disposed = false;
  let notify: ((message: string | null) => void) | null = null;
  const camera = new Camera();

  const fit = () => camera.fit(bounds, canvas.width / canvas.height, 1.08);
  const draw = () => {
    if (!resources || gl.isContextLost()) return;
    camera.clip(bounds);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearDepth(0);
    gl.clearColor(.026, .033, .045, 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.GREATER);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(resources.program);
    gl.bindVertexArray(resources.vao);
    gl.uniformMatrix4fv(resources.viewProjection, false, Float32Array.from(camera.viewProjection(canvas.width / canvas.height)));
    gl.drawElements(gl.TRIANGLES, body.indices.length, gl.UNSIGNED_INT, 0);
  };
  const initialize = () => {
    resources = createResources(gl, positions, body.normals, body.indices);
    draw();
    if (gl.getError() !== gl.NO_ERROR) throw new Error('The WebGL2 preview could not be drawn.');
  };
  const lost = (event: Event) => {
    event.preventDefault();
    resources = null;
    if (controls) controls.enabled = false;
    notify?.('WebGL2 context lost. Waiting to restore the preview.');
  };
  const restored = () => {
    if (disposed) return;
    try {
      initialize();
      if (controls) controls.enabled = true;
      notify?.(null);
    } catch {
      resources?.dispose();
      resources = null;
      notify?.('WebGL2 preview could not be restored. Reopen the file to retry.');
    }
  };
  const fitAndDraw = () => { fit(); draw(); };
  const keyboard = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    switch (event.key) {
      case 'f': case 'F': fit(); break;
      case 'ArrowLeft': orbit(camera, -.12, 0); break;
      case 'ArrowRight': orbit(camera, .12, 0); break;
      case 'ArrowUp': orbit(camera, 0, -.12); break;
      case 'ArrowDown': orbit(camera, 0, .12); break;
      case '+': case '=': zoom(camera, .8); break;
      case '-': zoom(camera, 1.25); break;
      default: return;
    }
    event.preventDefault();
    draw();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    controls?.dispose();
    observer?.disconnect();
    canvas.removeEventListener('keydown', keyboard);
    canvas.removeEventListener('dblclick', fitAndDraw);
    canvas.removeEventListener('webglcontextlost', lost);
    canvas.removeEventListener('webglcontextrestored', restored);
    resources?.dispose();
    resources = null;
    notify = null;
    canvas.remove();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  try { fit(); initialize(); }
  catch (error) { dispose(); throw error; }

  return {
    mount(host, onState) {
      if (disposed) return;
      notify = onState;
      canvas.addEventListener('webglcontextlost', lost);
      canvas.addEventListener('webglcontextrestored', restored);
      canvas.addEventListener('keydown', keyboard);
      canvas.addEventListener('dblclick', fitAndDraw);
      host.append(canvas);
      controls = new OrbitControls(canvas, () => camera, draw);
      const resize = () => {
        const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        const w = Math.max(1, Math.min(4096, Math.round(host.clientWidth * dpr)));
        const h = Math.max(1, Math.min(4096, Math.round(host.clientHeight * dpr)));
        const factor = Math.min(1, Math.sqrt(4_194_304 / (w * h)));
        canvas.width = Math.max(1, Math.floor(w * factor));
        canvas.height = Math.max(1, Math.floor(h * factor));
      };
      resize();
      fitAndDraw();
      observer = new ResizeObserver(() => { resize(); draw(); });
      observer.observe(host);
      if (gl.isContextLost()) lost(new Event('webglcontextlost'));
    },
    dispose,
  };
}
