'use strict'

/**
 * Minimal PNG codec (8-bit, non-interlaced).
 *
 * Electron's `nativeImage.toBitmap()` returns platform dependent channel order,
 * which silently breaks colour comparisons (and therefore template matching) in
 * subtle ways.  PNG bytes are unambiguous, so the plugin decodes PNG instead and
 * only ever deals with plain RGBA.
 */

const zlib = require('zlib')

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

/**
 * Decode a PNG buffer into `{ width, height, data }` where `data` is RGBA.
 */
function decode(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer)
  if (buffer.length < 8 || !buffer.slice(0, 8).equals(SIGNATURE)) {
    throw new Error('不是有效的 PNG 数据')
  }
  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat = []

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.toString('ascii', offset + 4, offset + 8)
    const start = offset + 8
    const end = start + length
    if (end > buffer.length) break
    if (type === 'IHDR') {
      width = buffer.readUInt32BE(start)
      height = buffer.readUInt32BE(start + 4)
      bitDepth = buffer[start + 8]
      colorType = buffer[start + 9]
      interlace = buffer[start + 12]
    } else if (type === 'IDAT') {
      idat.push(buffer.slice(start, end))
    } else if (type === 'IEND') {
      break
    }
    offset = end + 4 // skip CRC
  }

  if (!width || !height) throw new Error('PNG 缺少 IHDR')
  if (bitDepth !== 8) throw new Error(`不支持的位深：${bitDepth}`)
  if (interlace !== 0) throw new Error('不支持隔行扫描 PNG')
  if (![0, 2, 4, 6].includes(colorType)) throw new Error(`不支持的颜色类型：${colorType}`)

  const raw = zlib.inflateSync(Buffer.concat(idat))
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1
  const stride = width * channels
  const pixels = Buffer.alloc(height * stride)
  let pos = 0
  let prev = Buffer.alloc(stride)

  for (let y = 0; y < height; y += 1) {
    const filter = raw[pos]
    pos += 1
    const line = Buffer.from(raw.slice(pos, pos + stride))
    pos += stride
    for (let i = 0; i < stride; i += 1) {
      const a = i >= channels ? line[i - channels] : 0
      const b = prev[i]
      const c = i >= channels ? prev[i - channels] : 0
      switch (filter) {
        case 0:
          break
        case 1:
          line[i] = (line[i] + a) & 0xff
          break
        case 2:
          line[i] = (line[i] + b) & 0xff
          break
        case 3:
          line[i] = (line[i] + ((a + b) >> 1)) & 0xff
          break
        case 4:
          line[i] = (line[i] + paeth(a, b, c)) & 0xff
          break
        default:
          throw new Error(`未知的 PNG 行过滤器：${filter}`)
      }
    }
    line.copy(pixels, y * stride)
    prev = line
  }

  // normalise to RGBA
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    if (channels === 4) {
      data[i * 4] = pixels[i * 4]
      data[i * 4 + 1] = pixels[i * 4 + 1]
      data[i * 4 + 2] = pixels[i * 4 + 2]
      data[i * 4 + 3] = pixels[i * 4 + 3]
    } else if (channels === 3) {
      data[i * 4] = pixels[i * 3]
      data[i * 4 + 1] = pixels[i * 3 + 1]
      data[i * 4 + 2] = pixels[i * 3 + 2]
      data[i * 4 + 3] = 255
    } else if (channels === 2) {
      const v = pixels[i * 2]
      data[i * 4] = v
      data[i * 4 + 1] = v
      data[i * 4 + 2] = v
      data[i * 4 + 3] = pixels[i * 2 + 1]
    } else {
      const v = pixels[i]
      data[i * 4] = v
      data[i * 4 + 1] = v
      data[i * 4 + 2] = v
      data[i * 4 + 3] = 255
    }
  }

  return { width, height, data }
}

function crc32(buffer) {
  let table = crc32.table
  if (!table) {
    table = crc32.table = new Int32Array(256)
    for (let i = 0; i < 256; i += 1) {
      let c = i
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      table[i] = c
    }
  }
  let crc = -1
  for (let i = 0; i < buffer.length; i += 1) crc = (crc >>> 8) ^ table[(crc ^ buffer[i]) & 0xff]
  return (crc ^ -1) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/** Encode RGBA data as a PNG. */
function encode({ width, height, data }) {
  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0 // filter: none
    data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // colour type: RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Crop an RGBA image. */
function crop(image, x, y, width, height) {
  const out = Buffer.alloc(width * height * 4)
  for (let row = 0; row < height; row += 1) {
    const src = ((y + row) * image.width + x) * 4
    image.data.copy(out, row * width * 4, src, src + width * 4)
  }
  return { width, height, data: out }
}

module.exports = { decode, encode, crop, SIGNATURE }
