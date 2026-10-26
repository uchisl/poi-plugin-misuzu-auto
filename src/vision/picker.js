'use strict'

/**
 * Template capture helper.
 *
 * Saving a usable template needs a screenshot of the game *with the button on
 * screen*.  This module gives the UI the pieces to do that without a canvas
 * editor: take a frame, show it in the panel, let the user drag a rectangle, then
 * crop that rectangle out of the same frame and store it.
 *
 * Coordinates here are frame pixels; `capture.saveTemplate` converts nothing,
 * it just crops, and matching later works in frame pixels too — the conversion
 * into 1200x720 game space happens only when clicking.
 */

const bridge = require('../bridge')
const capture = require('./capture')
const png = require('./png')

let lastFrame = null

/** Grab a frame and cache it (the UI renders it as a data URL). */
async function grab() {
  const contents = bridge.getGameWebContents()
  if (!contents) throw new Error('没有找到游戏页面，无法截图')
  const frame = await capture.capture(contents)
  lastFrame = frame
  return {
    width: frame.width,
    height: frame.height,
    rect: await bridge.measure(contents),
    dataUrl: `data:image/png;base64,${png.encode(frame.image).toString('base64')}`,
  }
}

function currentFrame() {
  return lastFrame
}

/**
 * Crop the last frame and save it as a template.
 * `rect` is `{ x, y, width, height }` in frame pixels.
 */
async function saveFromLastFrame(name, rect) {
  if (!lastFrame) throw new Error('请先截图')
  const x = Math.max(0, Math.round(rect.x))
  const y = Math.max(0, Math.round(rect.y))
  const width = Math.max(1, Math.round(rect.width))
  const height = Math.max(1, Math.round(rect.height))
  if (x + width > lastFrame.width) throw new Error('裁剪区域超出画面宽度')
  if (y + height > lastFrame.height) throw new Error('裁剪区域超出画面高度')
  const cropped = png.crop(lastFrame.image, x, y, width, height)
  return capture.saveImage(name, cropped, { x, y, width, height })
}

module.exports = { grab, currentFrame, saveFromLastFrame }
