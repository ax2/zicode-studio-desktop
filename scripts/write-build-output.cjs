const { randomUUID } = require("node:crypto");
const { closeSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");

const windowsRenameDelays = [4, 8, 16, 32, 64, 128];
const wait = new Int32Array(new SharedArrayBuffer(4));

function publish(staging, destination) {
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(staging, destination);
      return;
    } catch (error) {
      const delay = windowsRenameDelays[attempt];
      if (process.platform !== "win32" || delay === undefined || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      // Windows can refuse replacement while a reader holds the destination open.
      Atomics.wait(wait, 0, 0, delay);
    }
  }
}

function writeBuildOutput(destination, contents) {
  let current;
  try {
    current = readFileSync(destination);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  // Cargo watches the modification times of packaged resources.
  if (current?.equals(contents)) return;

  // A running development server can read the previous bundle during a build.
  const staging = `${destination}.${randomUUID()}.tmp`;
  const descriptor = openSync(staging, "wx");
  try {
    try {
      writeFileSync(descriptor, contents);
    } finally {
      closeSync(descriptor);
    }
    publish(staging, destination);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
}

module.exports = { writeBuildOutput };
