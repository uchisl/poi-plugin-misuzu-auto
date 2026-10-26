// Check the formation prompt template against screenshots that are *not* the formation screen.
//
// A template is only useful if it stays quiet everywhere else, so the test is negative: run it
// over every saved frame and confirm the non-formation ones score below the threshold while
// the formation ones score above it.

const fs = require('fs')
const path = require('path')
const png = require('D:/dsh-work/poi-plugin-kan-auto/src/vision/png')
const { match } = require('D:/dsh-work/poi-plugin-kan-auto/src/vision/match')

const SHOTS = 'D:/dsh-work/shots'
const TEMPLATE = 'D:/dsh-work/poi-plugin-kan-auto/assets/templates/formation-prompt.png'

const template = png.decode(fs.readFileSync(TEMPLATE))
const files = fs.readdirSync(SHOTS).filter(name => name.endsWith('.png'))

// screenshots known to be the formation screen, so the test knows which way each should go
const positive = new Set(['formation-screen.png', 'formation-now.png', 'formation-now2.png', 'formation-main.png'])

const rows = []
for (const name of files) {
  let image
  try {
    image = png.decode(fs.readFileSync(path.join(SHOTS, name)))
  } catch (_) {
    continue
  }
  if (image.width !== 1200 || image.height !== 720) continue
  const hits = match(image, template, { threshold: 0.5, maxResults: 1 })
  rows.push({
    name,
    expected: positive.has(name) ? 'formation' : 'other',
    score: hits.length ? Number(hits[0].score.toFixed(3)) : 0,
    at: hits.length ? `${Math.round(hits[0].x)},${Math.round(hits[0].y)}` : null,
  })
}

rows.sort((a, b) => b.score - a.score)

const positives = rows.filter(r => r.expected === 'formation')
const negatives = rows.filter(r => r.expected === 'other')
const lowestPositive = positives.length ? Math.min(...positives.map(r => r.score)) : 0
const highestNegative = negatives.length ? Math.max(...negatives.map(r => r.score)) : 0

console.log('top 12 by score:')
for (const row of rows.slice(0, 12)) {
  console.log(`  ${row.score.toFixed(3)}  ${row.expected.padEnd(9)} ${row.name}${row.at ? ` @${row.at}` : ''}`)
}
console.log('')
console.log(`positives: ${positives.length}, lowest score ${lowestPositive.toFixed(3)}`)
console.log(`negatives: ${negatives.length}, highest score ${highestNegative.toFixed(3)}`)
console.log(lowestPositive > highestNegative ? 'SEPARABLE' : 'OVERLAP — threshold cannot separate them')
