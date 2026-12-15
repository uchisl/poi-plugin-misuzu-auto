'use strict'

const fs = require('fs')
const path = require('path')
const png = require('../vision/png')

// Game coordinates, then the row offset, width, and height in the template image.
const layout = {
  "port.sortie": [298, 405, 0, 198, 122],
  "port.supply": [110, 350, 122, 112, 94],
  "expedition.entry": [1007, 438, 216, 223, 115],
  "expedition.decide": [1025, 670, 331, 283, 61],
  "expedition.start": [920, 667, 392, 252, 53],
  "expedition.resupply": [742, 663, 445, 56, 58],
  "expedition.fleet2": [587, 170, 503, 40, 41],
  "expedition.fleet3": [632, 170, 544, 40, 41],
  "expedition.fleet4": [677, 170, 585, 40, 41],
  "expedition.sector204": [204, 675, 626, 46, 43],
  "expedition.sector265": [265, 675, 669, 46, 43],
  "expedition.sector325": [325, 675, 712, 46, 43],
  "expedition.sector385": [385, 675, 755, 46, 43],
  "expedition.sector445": [445, 675, 798, 46, 43],
  "expedition.sector505": [505, 675, 841, 46, 43],
  "expedition.sector565": [565, 675, 884, 46, 43],
  "expedition.next": [451, 626, 927, 40, 44],
  "expedition.list": [494, 213, 971, 659, 39],
  "expedition.fleet-heading": [561, 123, 1010, 91, 30]
}

let atlas
const controls = Object.fromEntries(Object.entries(layout).map(([name, [gx, gy, offset, w, h]]) => {
  let image
  return [name, {
    gx,
    gy,
    w,
    h,
    get image() {
      if (!image) {
        if (!atlas) {
          atlas = png.decode(fs.readFileSync(path.join(__dirname, '../../assets/templates/expedition-controls.png')))
        }
        image = png.crop(atlas, 0, offset, w, h)
      }
      return image
    },
  }]
}))

module.exports = controls
