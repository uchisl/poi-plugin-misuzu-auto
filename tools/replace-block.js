// Replace a run of lines in a file, located by their first and last line content.
//
// Usage: node tools/replace-block.js <file> <firstLineFile> <lastLineFile> <replacementFile>

const fs = require('fs')

const [, , file, firstFile, lastFile, replacementFile] = process.argv
if (!file || !firstFile || !lastFile || !replacementFile) {
  console.error('usage: node tools/replace-block.js <file> <firstLineFile> <lastLineFile> <replacementFile>')
  process.exit(2)
}

const lines = fs.readFileSync(file, 'utf8').split('\n')
const first = fs.readFileSync(firstFile, 'utf8').trim()
const last = fs.readFileSync(lastFile, 'utf8').trim()

const from = lines.findIndex(line => line.includes(first))
if (from < 0) {
  console.error(`first line not found: ${first}`)
  process.exit(1)
}
let to = -1
for (let i = from; i < lines.length; i += 1) {
  if (lines[i].includes(last)) {
    to = i
    break
  }
}
if (to < 0) {
  console.error(`last line not found after ${from}: ${last}`)
  process.exit(1)
}

const replacement = fs.readFileSync(replacementFile, 'utf8').replace(/\n$/, '')
const next = [...lines.slice(0, from), ...replacement.split('\n'), ...lines.slice(to + 1)]
fs.writeFileSync(file, next.join('\n'))
console.log(`replaced lines ${from + 1}..${to + 1} (${to - from + 1} lines) with ${replacement.split('\n').length}`)
