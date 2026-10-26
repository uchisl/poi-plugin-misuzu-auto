// Replace a function body in a source file by locating its start and the next top-level block.
//
// Usage: node tools/replace-function.js <file> <functionName> <replacementFile>

const fs = require('fs')

const [, , file, fnName, replacementFile] = process.argv
if (!file || !fnName || !replacementFile) {
  console.error('usage: node tools/replace-function.js <file> <functionName> <replacementFile>')
  process.exit(2)
}

const source = fs.readFileSync(file, 'utf8')
const start = source.indexOf(`async function ${fnName}(`)
const startAlt = source.indexOf(`function ${fnName}(`)
const from = start >= 0 ? start : startAlt
if (from < 0) {
  console.error(`function ${fnName} not found`)
  process.exit(1)
}
const end = source.indexOf('/**', from)
if (end < 0) {
  console.error('could not find the end of the function (no following docblock)')
  process.exit(1)
}

const replacement = fs.readFileSync(replacementFile, 'utf8')
const next = source.slice(0, from) + replacement + source.slice(end)
fs.writeFileSync(file, next)
console.log(`replaced ${fnName} (${end - from} -> ${replacement.length} bytes)`)
