const fs = require('node:fs');
const path = require('node:path');
const { isMainThread, threadId, getEnvironmentData, setEnvironmentData } = require('node:worker_threads');

// Workers inherit -r and share a PID. Only the main thread may run the TAP
// hook, which writes one result file per PID. Merge worker hits before it runs.
const namespace = process.env.STRYKER_NAMESPACE;
if (process.env.STRYKER_DRY_RUN === 'true') {
  if (isMainThread) {
    const directory = fs.mkdtempSync(path.resolve('stryker-workers-'));
    setEnvironmentData(namespace, directory);
    process.on('exit', () => {
      const coverage = globalThis[namespace].mutantCoverage ??= { static: {}, perTest: {} };
      for (const file of fs.readdirSync(directory)) {
        if (!file.endsWith('.json')) continue;
        const hits = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
        for (const [id, count] of Object.entries(hits)) {
          coverage.static[id] = (coverage.static[id] ?? 0) + count;
        }
      }
    });
  } else {
    process.on('exit', () => {
      const hits = globalThis[namespace]?.mutantCoverage?.static;
      if (!hits) return;
      // An unreferenced worker can finish while the main thread is exiting.
      const file = path.join(getEnvironmentData(namespace), String(threadId));
      fs.writeFileSync(file, JSON.stringify(hits));
      fs.renameSync(file, file + '.json');
    });
  }
}

if (isMainThread && namespace) {
  const hookFile = process.argv.pop();
  require(hookFile);
}
