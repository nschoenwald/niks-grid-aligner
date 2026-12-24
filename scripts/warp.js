import { WEBP_MAX_SIDE } from "./constants.js";
import { multiply } from "./solver.js";

const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float((gl_VertexID & 1) << 2) - 1.0, float((gl_VertexID & 2) << 1) - 1.0);
  uv = vec2((p.x + 1.0) / 2.0, (1.0 - p.y) / 2.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D image;
uniform mat3 map;
uniform vec2 size;
in vec2 uv;
out vec4 color;

// Catmull-Rom filter in nine bilinear taps, for clean enlargement
vec4 catmullRom(vec2 st) {
  vec2 p = st * size - 0.5;
  vec2 b = floor(p);
  vec2 f = p - b;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (b - 0.5) / size;
  vec2 t12 = (b + w2 / w12 + 0.5) / size;
  vec2 t3 = (b + 2.5) / size;
  vec4 c = vec4(0.0);
  c += textureLod(image, vec2(t0.x, t0.y), 0.0) * w0.x * w0.y;
  c += textureLod(image, vec2(t12.x, t0.y), 0.0) * w12.x * w0.y;
  c += textureLod(image, vec2(t3.x, t0.y), 0.0) * w3.x * w0.y;
  c += textureLod(image, vec2(t0.x, t12.y), 0.0) * w0.x * w12.y;
  c += textureLod(image, vec2(t12.x, t12.y), 0.0) * w12.x * w12.y;
  c += textureLod(image, vec2(t3.x, t12.y), 0.0) * w3.x * w12.y;
  c += textureLod(image, vec2(t0.x, t3.y), 0.0) * w0.x * w3.y;
  c += textureLod(image, vec2(t12.x, t3.y), 0.0) * w12.x * w3.y;
  c += textureLod(image, vec2(t3.x, t3.y), 0.0) * w3.x * w3.y;
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec3 q = map * vec3(uv, 1.0);
  vec2 st = q.xy / q.z;
  vec2 dx = dFdx(st);
  vec2 dy = dFdy(st);
  if ( st.x < 0.0 || st.y < 0.0 || st.x > 1.0 || st.y > 1.0 ) {
    color = vec4(0.0);
    return;
  }

  // Image pixels per output pixel. Perspective enlarges one side of a map and shrinks the other, so each pixel gets
  // the filter it needs: the sharper one for enlarging, the mipmaps for shrinking.
  float footprint = max(length(dx * size), length(dy * size));
  float shrink = smoothstep(1.0, 1.25, footprint);
  color = vec4(0.0);
  if ( shrink < 1.0 ) color += catmullRom(st) * (1.0 - shrink);
  if ( shrink > 0.0 ) color += textureGrad(image, st, dx, dy) * shrink;
}`;

/** Thrown when the browser can't make an image of the requested size. */
export class OutputTooLargeError extends Error {}

/**
 * The largest output side this browser can create.
 * @returns {number}
 */
export function maxOutputSide() {
  const gl = document.createElement("canvas").getContext("webgl2");
  if ( !gl ) return 0;
  const limit = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), WEBP_MAX_SIDE);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return limit;
}

/**
 * @param {WebGL2RenderingContext} gl
 * @param {number} type
 * @param {string} source
 * @returns {WebGLShader}
 */
function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if ( !gl.getShaderParameter(shader, gl.COMPILE_STATUS) ) throw new Error(gl.getShaderInfoLog(shader));
  return shader;
}

/**
 * Straighten an image.
 * @param {HTMLImageElement|HTMLVideoElement} source
 * @param {number} sourceWidth
 * @param {number} sourceHeight
 * @param {number[]} matrix    Maps output pixels to image pixels
 * @param {number} width       Output width
 * @param {number} height      Output height
 * @param {number} [quality]   WebP quality
 * @returns {Promise<Blob>}
 * @throws {OutputTooLargeError}
 */
export async function warpImage(source, sourceWidth, sourceHeight, matrix, width, height, quality = 0.92) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
  if ( !gl ) throw new Error("WebGL2 is not available");
  try {
    // A browser may quietly make a smaller buffer than asked for, which would cut off the map
    if ( (gl.drawingBufferWidth !== width) || (gl.drawingBufferHeight !== height) ) {
      throw new OutputTooLargeError(`Got ${gl.drawingBufferWidth} × ${gl.drawingBufferHeight} instead of ${width} × ${height}`);
    }
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if ( !gl.getProgramParameter(program, gl.LINK_STATUS) ) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
    if ( anisotropy ) {
      const max = gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
    }

    // Output 0..1 to image 0..1, so the shader doesn't lose precision on large maps
    const fromUnit = [width, 0, 0, 0, height, 0, 0, 0, 1];
    const toUnit = [1 / sourceWidth, 0, 0, 0, 1 / sourceHeight, 0, 0, 0, 1];
    const m = multiply(toUnit, multiply(matrix, fromUnit));
    gl.uniformMatrix3fv(gl.getUniformLocation(program, "map"), false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
    gl.uniform2f(gl.getUniformLocation(program, "size"), sourceWidth, sourceHeight);
    gl.uniform1i(gl.getUniformLocation(program, "image"), 0);

    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const error = gl.getError();
    if ( error !== gl.NO_ERROR ) throw new Error(`WebGL error ${error}`);

    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", quality));
    if ( !blob ) throw new Error("The browser could not encode the image");
    return blob;
  } finally {
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
