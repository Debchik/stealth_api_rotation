const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

function latestVersion(tags) {
  const versions = tags.map(tag => tag.replace(/^v/, ''))
    .filter(version => /^(?:(?:0|[1-9]\d*)\.){2}(?:0|[1-9]\d*)$/.test(version));
  return versions.sort(new Intl.Collator('en', { numeric: true }).compare).at(-1);
}

// Draw the small alphabet as pixels so the lettering needs no external fonts.
const pixels = {
  '0': '.###. #...# #...# #...# #...# #...# .###.',
  '1': '..#.. .##.. ..#.. ..#.. ..#.. ..#.. #####',
  '2': '.###. #...# ....# ...#. ..#.. .#... #####',
  '3': '####. ....# ....# .###. ....# ....# ####.',
  '4': '...#. ..##. .#.#. #..#. ##### ...#. ...#.',
  '5': '##### #.... #.... ####. ....# ....# ####.',
  '6': '.###. #.... #.... ####. #...# #...# .###.',
  '7': '##### ....# ...#. ..#.. .#... .#... .#...',
  '8': '.###. #...# #...# .###. #...# #...# .###.',
  '9': '.###. #...# #...# .#### ....# ....# .###.',
  '.': '. . . . . . #',
  '!': '# # # # # . #',
  V: '#...# #...# #...# #...# #...# .#.#. ..#..',
  e: '..... ..... .###. #...# ##### #.... .####',
  h: '#.... #.... ####. #...# #...# #...# #...#',
  i: '# . # # # # #',
  n: '..... ..... ####. #...# #...# #...# #...#',
  o: '..... ..... .###. #...# #...# #...# .###.',
  r: '.... .... #.## ##.. #... #... #...',
  s: '..... ..... .#### #.... .###. ....# ####.',
  В: '####. #...# #...# ####. #...# #...# ####.',
  а: '..... ..... .###. ....# .#### #...# .####',
  д: '....... ....... ..####. ..#..#. ..#..#. .#...#. ####### #.....#',
  ж: '....... ....... #..#..# .#.#.#. ..###.. .#.#.#. #..#..#',
  и: '..... ..... #...# #..## #.#.# ##..# #...#',
  н: '..... ..... #...# #...# ##### #...# #...#',
  п: '..... ..... ##### #...# #...# #...# #...#',
  р: '..... ..... ####. #...# #...# #...# ####. #.... #....',
  с: '..... ..... .#### #.... #.... #.... .####',
  т: '..... ..... ##### ..#.. ..#.. ..#.. ..#..',
  у: '..... ..... #...# #...# #...# #...# .#### ....# .###.',
  я: '..... ..... .#### #...# .#### .#..# #...#',
};
pixels.е = pixels.e;
pixels.о = pixels.o;

function splash(message) {
  if (!message) return '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>\n';

  let x = 0;
  let path = '';
  for (const letter of message) {
    if (letter === ' ') {
      x += 4;
      continue;
    }
    const rows = pixels[letter].split(' ');
    for (const [y, row] of rows.entries()) {
      for (const run of row.matchAll(/#+/g)) {
        path += `M${x + run.index} ${y}h${run[0].length}v1h-${run[0].length}z`;
      }
    }
    x += rows[0].length + 1;
  }
  // Leave room for the full pulse and the vertical rise at 8 degrees.
  const width = Math.ceil(x * 1.05) + 5;
  const height = Math.ceil(width * 0.14) + 13;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 3}" height="${height * 3}" viewBox="0 0 ${width} ${height}" role="img">
  <title>${message}</title>
  <style>
    @media (prefers-reduced-motion: no-preference) {
      .pulse { animation: pulse 0.6s ease-in-out infinite alternate }
      @keyframes pulse { to { transform: scale(1.05) } }
    }
  </style>
  <defs><path id="letters" d="${path}"/></defs>
  <g transform="translate(${width / 2} ${height / 2}) rotate(-8)">
    <g class="pulse">
      <g transform="translate(${-x / 2} -4)">
        <use href="#letters" x="0.8" y="1" fill="#573300" stroke="#382200" stroke-width="0.8"/>
        <use href="#letters" fill="#ffff55" stroke="#382200" stroke-width="0.8" paint-order="stroke"/>
      </g>
    </g>
  </g>
</svg>\n`;
}

function splashes(tags) {
  const version = latestVersion(tags);
  return {
    en: splash(version && `Version ${version} is here!`),
    ru: splash(version && `Версия ${version} уже доступна!`),
  };
}

if (require.main === module) {
  const directory = process.argv[2] || '.build/readme-splash';
  const refs = execFileSync('git', ['ls-remote', '--tags', '--refs', 'origin'], { encoding: 'utf8' });
  const tags = Array.from(refs.matchAll(/\trefs\/tags\/(.+)$/gm), match => match[1]);
  mkdirSync(directory, { recursive: true });
  for (const [language, svg] of Object.entries(splashes(tags))) {
    writeFileSync(join(directory, language + '.svg'), svg);
  }
}

module.exports = { splashes };
