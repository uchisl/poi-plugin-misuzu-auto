// Insert text right after a marker line in a file.
//
// Usage: node tools/insert-after.js <file> <markerFile> <insertFile>
//   markerFile contains the exact line to insert after.

const fs = require('fs')

const [, , file, markerFile, insertFile] = process.argv
if (!file || !markerFile || !insertFile) {
  console.error('usage: node tools/insert-after.js <file> <markerFile> <insertFile>')
  process.exit(2)
}

const source = fs.readFileSync(file, 'utf8')
const marker = fs.readFileSync(markerFile, 'utf8').trim()
const insert = fs.readFileSync(insertFile, 'utf8')

const at = source.indexOf(marker)
if (at < 0) {
  console.error(`marker not found: ${marker}`)
  process.exit(1)
}
const lineEnd = source.indexOf('\n', at)
if (lineEnd < 0) {
  console.error('marker is the last line')
  process.exit(1)
}

const next = source.slice(0, lineEnd + 1) + insert + source.slice(lineEnd + 1)
fs.writeFileSync(file, next)
console.log(`inserted ${insert.length} bytes after: ${marker}`)
