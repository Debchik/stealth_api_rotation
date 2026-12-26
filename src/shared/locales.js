const { readdirSync } = require('node:fs');
const { join } = require('node:path');

// Only bundled files supply locale IDs. Settings and system locale strings never become paths.
const directory = join(__dirname, 'locales');
const files = readdirSync(directory).filter(name => name.endsWith('.json')).sort();
module.exports = Object.fromEntries(files.map(name => {
  const id = name.slice(0, -5);
  if (new Intl.Locale(id).baseName !== id) throw new Error('Expected a canonical locale ID: ' + id);
  return [id, require(join(directory, name))];
}));
