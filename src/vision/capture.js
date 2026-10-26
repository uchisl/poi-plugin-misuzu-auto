'use strict'

/**
 * Screen capture + template store.
 *
 * Templates are cropped button bitmaps, saved as PNG under the poi app data
 * directory so they survive plugin updates:
 *   %APPDATA%/poi/kan-auto/templates/<name>.png
 *
 * The manifest (`templates.json`) keeps the match threshold per template and a
 * human label, so the panel can list and re-tune them without touching files.
 */

const fs = require('fs')
const path = require('path')
const png = require('./png')

const REMOTE_KEY = 'kan-auto'

function getRemote() {
  // eslint-disable-next-line global-require
  return require('@electron/remote')
}

/** Where templates live. */
function templateDir() {
  const remote = getRemote()
  const appData = remote.app.getPath('appData')
  return path.join(appData, 'poi', 'kan-auto', 'templates')
}

function manifestPath() {
  return path.join(templateDir(), 'templates.json')
}

function ensureDir() {
  const dir = templateDir()
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function readManifest() {
  try {
    const raw = fs.readFileSync(manifestPath(), 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (_) {
    return {}
  }
}

function writeManifest(manifest) {
  try {
    ensureDir()
    fs.writeFileSync(manifestPath(), JSON.stringify(manifest, null, 2), 'utf8')
    return true
  } catch (err) {
    return false
  }
}

/**
 * Grab one frame of the game page as RGBA.
 * Uses `capturePage()` (independent of window focus) and decodes the PNG it
 * returns, so the pixel layout is guaranteed to be RGBA.
 *
 * @returns {Promise<{image: object, width: number, height: number}>}
 */
async function capture(contents) {
  const wc = contents
  if (!wc) throw new Error('没有游戏页面可截图')
  const image = await wc.capturePage()
  const size = image.getSize()
  let buffer
  const pngBuffer = image.toPNG()
  if (pngBuffer && pngBuffer.length) {
    const decoded = png.decode(pngBuffer)
    return { image: decoded, width: decoded.width, height: decoded.height, scale: decoded.width / (size.width || decoded.width) }
  }
  // fallback: raw bitmap (platform dependent order, only used if PNG fails)
  buffer = image.toBitmap()
  return {
    image: { width: size.width, height: size.height, data: buffer },
    width: size.width,
    height: size.height,
    scale: 1,
  }
}

/** Persist an already-cropped RGBA image as a named template. */
function saveImage(name, image, sourceRect) {
  if (!name) throw new Error('模板需要名称')
  if (!image || !image.width || !image.height) throw new Error('裁剪区域无效')
  const dir = ensureDir()
  const file = path.join(dir, `${sanitize(name)}.png`)
  fs.writeFileSync(file, png.encode(image))
  const manifest = readManifest()
  manifest[name] = {
    name,
    file: path.basename(file),
    width: image.width,
    height: image.height,
    threshold: (manifest[name] && manifest[name].threshold) || 0.82,
    createdAt: Date.now(),
    // where it was sampled, useful when debugging a bad template
    source: sourceRect,
  }
  writeManifest(manifest)
  return { ok: true, name, file, width: image.width, height: image.height }
}

/** Capture the game and save a template cropped from that frame. */
async function saveTemplate(name, rect, contents) {
  if (!name) throw new Error('模板需要名称')
  const frame = await capture(contents)
  const { x, y, width, height } = rect
  if (width <= 0 || height <= 0) throw new Error('裁剪区域无效')
  const cropped = png.crop(frame.image, Math.round(x), Math.round(y), Math.round(width), Math.round(height))
  return saveImage(name, cropped, rect)
}

function sanitize(name) {
  return String(name).replace(/[^\w\u4e00-\u9fa5-]+/g, '_').slice(0, 60)
}

/** Load one template as an RGBA image. */
function loadTemplate(name) {
  const manifest = readManifest()
  const entry = manifest[name]
  if (!entry || !entry.file) return null
  try {
    const buffer = fs.readFileSync(path.join(templateDir(), entry.file))
    return { ...png.decode(buffer), meta: entry }
  } catch (_) {
    return null
  }
}

/** All templates as `[{ name, image, threshold, meta }]`. */
function loadAll() {
  const manifest = readManifest()
  const out = []
  for (const name of Object.keys(manifest)) {
    const loaded = loadTemplate(name)
    if (!loaded) continue
    out.push({
      name,
      image: loaded,
      threshold: Number(manifest[name].threshold) || 0.82,
      meta: manifest[name],
    })
  }
  return out
}

function list() {
  const manifest = readManifest()
  return Object.keys(manifest).map(name => ({ ...manifest[name], name }))
}

function remove(name) {
  const manifest = readManifest()
  const entry = manifest[name]
  if (!entry) return false
  try {
    fs.unlinkSync(path.join(templateDir(), entry.file))
  } catch (_) {
    /* already gone */
  }
  delete manifest[name]
  writeManifest(manifest)
  return true
}

function setThreshold(name, threshold) {
  const manifest = readManifest()
  if (!manifest[name]) return false
  manifest[name].threshold = Math.max(0.3, Math.min(0.999, Number(threshold) || 0.82))
  return writeManifest(manifest)
}

module.exports = {
  REMOTE_KEY,
  templateDir,
  capture,
  saveTemplate,
  saveImage,
  loadTemplate,
  loadAll,
  list,
  remove,
  setThreshold,
}
