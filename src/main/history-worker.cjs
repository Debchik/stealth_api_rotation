const { parentPort, workerData } = require('node:worker_threads');
const { HistoryDatabase } = require('./history-database.cjs');

// The connection belongs to this thread. SQLite operations and their replies
// run in port order, including a final close queued behind outstanding saves.
const database = new HistoryDatabase(workerData);
parentPort.on('message', ({ operation, value }) => {
  try {
    parentPort.postMessage({ result: database[operation](value) });
  } catch (error) {
    const { message, code, errcode } = error;
    parentPort.postMessage({ error: { message, code, errcode } });
  }
  if (operation === 'close') parentPort.close();
});
