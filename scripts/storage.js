import { DEFAULT_STORAGE_FOLDER, LOG, MODULE_ID } from "./constants.js";

/**
 * Where straightened images are saved, with the same rules as Nik's Token Studio: next to the original image when
 * that folder can be written to, otherwise in the storage folder from the settings.
 */

/** Top-level folders under user data that hold packages; files written there are lost on package updates. */
const PACKAGE_DIRS = ["systems", "modules"];

/**
 * @typedef {object} StorageTarget
 * @property {"data"|"s3"} source   FilePicker source
 * @property {string} path          Folder within the source, decoded, without leading or trailing slashes
 * @property {string} [bucket]      S3 bucket
 */

const filePicker = () => foundry.applications.apps.FilePicker.implementation;

/**
 * Turn a stored file path or URL into the place it lives in.
 * @param {string} src                       A file path, an S3 URL, or (with `isFolder`) a folder.
 * @param {object} [options]
 * @param {boolean} [options.isFolder=false] `src` is a folder rather than a file.
 * @returns {StorageTarget|null}             Null for places that can't or shouldn't be written to: data and blob
 *                                           URLs, other websites, Foundry's public folders, system and module
 *                                           folders, or a source this server doesn't offer.
 */
export function parseLocation(src, { isFolder = false } = {}) {
  if ( !src || /^(data|blob):/i.test(src) ) return null;
  const storages = game.data.files?.storages ?? ["data"];

  let source = "data";
  let bucket;
  let key = src;
  const s3 = filePicker().matchS3URL(src);
  if ( s3 ) {
    source = "s3";
    bucket = s3.groups.bucket;
    key = s3.groups.key;
  }
  else if ( /^[a-z][a-z\d+.-]*:/i.test(src) ) return null;
  if ( !storages.includes(source) ) return null;

  const parts = decodePath(key.split(/[?#]/)[0]).split("/").filter(Boolean);
  if ( !isFolder ) parts.pop();
  if ( (source === "data") && parts.length ) {
    const top = parts[0];
    if ( CONST.FILE_PICKER_PUBLIC_DIRS.includes(top) || PACKAGE_DIRS.includes(top) ) return null;
  }
  return { source, bucket, path: parts.join("/") };
}

/**
 * The storage folder from the settings, or the default one when the setting is empty or not writable.
 * @returns {StorageTarget}
 */
export function storageFolder() {
  const value = game.settings.get(MODULE_ID, "storagePath");
  return parseLocation(value, { isFolder: true }) ?? parseLocation(DEFAULT_STORAGE_FOLDER, { isFolder: true });
}

/**
 * Create the folder and its parents. Existing folders are fine.
 * @param {StorageTarget} target
 */
async function ensureFolder(target) {
  const FP = filePicker();
  let current = "";
  for ( const part of target.path.split("/").filter(Boolean) ) {
    current = current ? `${current}/${part}` : part;
    try {
      await FP.createDirectory(target.source, current, target.bucket ? { bucket: target.bucket } : {});
    } catch {
      // The folder already exists
    }
  }
}

/**
 * The name a straightened file starts with: the original's name without extension or an earlier `-aligned-<n>`.
 * @param {string} src
 * @returns {string}
 */
export function alignedBaseName(src) {
  let name = "";
  if ( src && !/^(data|blob):/i.test(src) ) {
    name = decodePath(src.split(/[?#]/)[0].split("/").pop() ?? "");
    name = name.replace(/\.[^.]*$/, "").replace(/-aligned-\d+$/, "");
  }
  name = name.replace(/[\\/:*?"<>|]+/g, "").trim();
  return name || "map";
}

/**
 * The next free number for `<base>-aligned-<number>` files. Browsing also checks that the folder can be read.
 * @param {StorageTarget} target
 * @param {string} base
 * @returns {Promise<number>}
 */
async function nextNumber(target, base) {
  const result = await filePicker().browse(target.source, target.path, target.bucket ? { bucket: target.bucket } : {});
  const pattern = new RegExp(`^${escapeRegExp(base)}-aligned-(\\d+)\\.[^.]+$`, "i");
  let highest = 0;
  for ( const file of result?.files ?? [] ) {
    const match = decodePath(file.split(/[?#]/)[0].split("/").pop()).match(pattern);
    if ( match ) highest = Math.max(highest, Number(match[1]));
  }
  return highest + 1;
}

/**
 * Save a straightened image as `<original name>-aligned-<number>.webp`.
 * @param {Blob} blob
 * @param {string} originalSrc
 * @returns {Promise<{path: string, fallback: boolean}>}  The stored path, and whether it went to the storage folder
 *                                                        although the setting asked for the original's folder.
 */
export async function saveAligned(blob, originalSrc) {
  const base = alignedBaseName(originalSrc);
  const wantsImageFolder = game.settings.get(MODULE_ID, "saveLocation") === "image";
  const targets = [];
  if ( wantsImageFolder ) {
    const next = parseLocation(originalSrc);
    if ( next ) targets.push({ target: next, create: false });
  }
  targets.push({ target: storageFolder(), create: true });

  let lastError;
  for ( const { target, create } of targets ) {
    try {
      if ( create ) await ensureFolder(target);
      const number = await nextNumber(target, base);
      const file = new File([blob], `${base}-aligned-${number}.webp`, { type: "image/webp" });
      const body = target.bucket ? { bucket: target.bucket } : {};
      const result = await filePicker().upload(target.source, target.path, file, body, { notify: false });
      if ( !result?.path ) throw new Error(`Upload of ${file.name} to ${target.source}:${target.path} failed`);
      return { path: result.path, fallback: wantsImageFolder && create };
    } catch (err) {
      lastError = err;
      console.warn(`${LOG} Could not save in ${target.source}:${target.path || "/"}, trying the next folder.`, err);
    }
  }
  throw lastError;
}

/**
 * Offer a file as a browser download, for when it can't be uploaded.
 * @param {Blob} blob
 * @param {string} originalSrc
 */
export function downloadAligned(blob, originalSrc) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${alignedBaseName(originalSrc)}-aligned.webp`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/**
 * @param {string} path
 * @returns {string}
 */
function decodePath(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * @param {string} text
 * @returns {string}
 */
function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
