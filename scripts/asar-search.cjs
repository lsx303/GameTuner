// Search files inside app.asar using Electron's ASAR-aware fs.
// Usage: electron-run-as-node asar-search.cjs <regex> <file> [context]
const fs = require('node:fs');

const [, , pattern, file, contextArg] = process.argv;
if (!pattern || !file) {
  console.error('usage: asar-search.cjs <regex> <file> [context]');
  process.exit(2);
}
const context = Number(contextArg ?? 0);
const lines = fs.readFileSync(file, 'utf8').split('\n');
const re = new RegExp(pattern);
let printed = 0;
lines.forEach((line, index) => {
  if (!re.test(line)) return;
  const start = Math.max(0, index - context);
  const end = Math.min(lines.length, index + context + 1);
  console.log(`--- line ${index + 1} ---`);
  for (let i = start; i < end; i += 1) console.log(`${i + 1}: ${lines[i]}`);
  printed += 1;
  if (printed > 40) process.exit(0);
});
console.log(`matches: ${printed}`);
