// Crop the formation-screen prompt out of a real screenshot and save it as a template.
//
// The prompt 「陣形を選択してください」 is the one thing only this screen draws, so a template
// of it is a much stronger signal than counting white pixels in a band: a colour count cannot
// tell the text from any other bright area that happens to sit in the same rows.
//
// Usage: node tools/make-formation-template.js <screenshot.png> <out.png> [x0 y0 x1 y1]

const fs = require('fs')
const path = require('path')
const png = require('D:/dsh-work/poi-plugin-kan-auto/src/vision/png')

const ROOT = 'D:/dsh-work/poi-plugin-kan-auto'

function decode(file) {
  return png.decode(fs.readFileSync(file))
}

/** Rows and columns that contain near-white pixels, so the crop hugs the glyphs. */
function inkBox(image, box) {
  const { width, data } = image
  let minX = Infinity
  let maxX = -1
  let minY = Infinity
  let maxY = -1
  for (let y = box.y0; y <= box.y1; y += 1) {
    for (let x = box.x0; x <= box.x1; x += 1) {
      const i = (y * width + x) * 4
      if (data[i] >= 200 && data[i + 1] >= 200 && data[i + 2] >= 200) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  return { minX, maxX, minY, maxY, empty: maxX < 0 }
}

/** Copy a rectangle into a new image. */
function crop(image, x0, y0, x1, y1) {
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  const out = { width: w, height: h, data: Buffer.alloc(w * h * 4) }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const s = ((y0 + y) * image.width + (x0 + x)) * 4
      const d = (y * w + x) * 4
      out.data[d] = image.data[s]
      out.data[d + 1] = image.data[s + 1]
      out.data[d + 2] = image.data[s + 2]
      out.data[d + 3] = image.data[s + 3]
    }
  }
  return out
}

const source = process.argv[2]
const outFile = process.argv[3]
if (!source || !outFile) {
  console.error('usage: node tools/make-formation-template.js <screenshot.png> <out.png> [x0 y0 x1 y1]')
  process.exit(2)
}

const args = process.argv.slice(4).map(Number)
const box =
  args.length === 4
    ? { x0: args[0], y0: args[1], x1: args[2], y1: args[3] }
    : { x0: 380, y0: 590, x1: 800, y1: 650 }

const image = decode(source)
if (image.width !== 1200 || image.height !== 720) {
  console.error(`unexpected size ${image.width}x${image.height}`)
  process.exit(1)
}

const ink = inkBox(image, box)
if (ink.empty) {
  console.error('no near-white pixels found in the given box')
  process.exit(1)
}

// a small margin, so the template keeps the glyph edges
const x0 = Math.max(0, ink.minX - 2)
const y0 = Math.max(0, ink.minY - 2)
const x1 = Math.min(image.width - 1, ink.maxX + 2)
const y1 = Math.min(image.height - 1, ink.maxY + 2)

const template = crop(image, x0, y0, x1, y1)
fs.mkdirSync(path.dirname(outFile), { recursive: true })
fs.writeFileSync(outFile, png.encode(template))

console.log(
  JSON.stringify(
    {
      ink,
      crop: { x0, y0, x1, y1, width: template.width, height: template.height },
      saved: outFile,
    },
    null,
    1,
  ),
)
