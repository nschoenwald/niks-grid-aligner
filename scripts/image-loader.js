import { ANALYSIS_MAX_SIDE } from "./constants.js";

/**
 * Loading map images for the editor.
 *
 * Images are fetched with `foundry.utils.fetchResource` and decoded from a same-origin blob URL, like Nik's Token
 * Studio does, so S3 / CDN images don't taint the canvas and aren't hit by the Chromium CORS cache bug
 * (https://crbug.com/409090). If the host refuses the request, the image is still shown, but its pixels can't be read.
 */

/**
 * @typedef {object} LoadedMap
 * @property {HTMLImageElement|HTMLVideoElement} element
 * @property {number} width
 * @property {number} height
 * @property {boolean} isVideo
 * @property {boolean} readable   Whether pixels can be read back (detection and straightening need this)
 * @property {function(): void} release   Free the map's memory when it's no longer shown
 */

/**
 * @param {string} src
 * @returns {boolean}
 */
export function isVideoPath(src) {
  const extension = src.split(/[?#]/)[0].split(".").pop()?.toLowerCase();
  return extension in CONST.VIDEO_FILE_EXTENSIONS;
}

/**
 * @param {string} url
 * @returns {Promise<HTMLImageElement>}
 */
async function decodeImage(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

/**
 * @param {string} url
 * @returns {Promise<HTMLVideoElement>}  Paused on an early frame
 */
function decodeVideo(url) {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.onerror = () => reject(new Error(`Could not load video ${url}`));
    video.onloadeddata = () => {
      video.onseeked = () => resolve(video);
      video.currentTime = Math.min(0.1, (video.duration || 0.2) / 2);
    };
    video.src = url;
  });
}

/**
 * @param {string} src
 * @returns {Promise<LoadedMap>}
 */
export async function loadMap(src) {
  const isVideo = isVideoPath(src);
  const decode = isVideo ? decodeVideo : decodeImage;
  let element;
  let url = null;
  let readable = true;
  const revoke = () => {
    if ( url ) URL.revokeObjectURL(url);
    url = null;
  };
  try {
    url = URL.createObjectURL(await foundry.utils.fetchResource(src));
    element = await decode(url);
    if ( !isVideo ) revoke(); // A video keeps reading from its blob URL
  } catch {
    revoke();
    readable = false;
    element = await decode(src);
  }
  const release = () => {
    if ( isVideo ) {
      element.removeAttribute("src");
      element.load();
    }
    revoke();
  };
  const width = element.naturalWidth || element.videoWidth;
  const height = element.naturalHeight || element.videoHeight;
  return { element, width, height, isVideo, readable, release };
}

/**
 * A grayscale copy for grid detection, capped at a size the browser handles quickly.
 * @param {LoadedMap} map
 * @returns {{data: Float32Array, width: number, height: number, scale: number}|null}  `scale` is analysis pixels per
 *   image pixel. Null when the pixels can't be read.
 */
export function readGray(map) {
  if ( !map.readable ) return null;
  const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(map.width, map.height));
  const width = Math.max(1, Math.round(map.width * scale));
  const height = Math.max(1, Math.round(map.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(map.element, 0, 0, width, height);
  try {
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const data = new Float32Array(width * height);
    for ( let i = 0; i < data.length; i++ ) {
      const p = i * 4;
      data[i] = (pixels[p] + pixels[p + 1] + pixels[p + 2]) / 3;
    }
    return { data, width, height, scale };
  } catch {
    return null;
  }
}
