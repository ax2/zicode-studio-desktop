// Offline evaluation for #768. Keys, devices, data and storage are all synthetic and in memory.
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

const profileId = "synthetic-profile";
const id = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const settingsFields = ["userAgent", "searchEngine", "verticalTabs"];
const validSearch = [null, "bing", "baidu", "google", "duckDuckGo"];

function exactKeys(value, keys) {
  assert.ok(
    value && Object.getPrototypeOf(value) === Object.prototype,
    "expected a plain JSON object",
  );
  assert.equal(Object.keys(value).length, keys.length, "unsupported or missing field");
  assert.ok(
    keys.every((key) => Object.hasOwn(value, key)),
    "unsupported or missing field",
  );
}

function validateSnapshot(snapshot) {
  exactKeys(snapshot, ["settingsBackup", "folders", "bookmarks"]);
  const { settingsBackup, folders, bookmarks } = snapshot;
  exactKeys(settingsBackup, ["format", "schemaVersion", "settings"]);
  assert.equal(settingsBackup.format, "zicode-browser-profile-settings");
  assert.equal(settingsBackup.schemaVersion, 2);
  const { settings } = settingsBackup;
  exactKeys(settings, settingsFields);
  assert.ok(
    settings.userAgent === null ||
      (typeof settings.userAgent === "string" &&
        /^[ -~]{1,512}$/.test(settings.userAgent) &&
        settings.userAgent.trim() === settings.userAgent),
    "invalid User-Agent",
  );
  assert.ok(validSearch.includes(settings.searchEngine), "invalid search engine");
  assert.ok(
    settings.verticalTabs === null || typeof settings.verticalTabs === "boolean",
    "invalid tab layout",
  );
  assert.ok(
    Array.isArray(folders) &&
      folders.length <= 1000 &&
      Array.isArray(bookmarks) &&
      bookmarks.length <= 50_000,
    "bookmark collection limit",
  );
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 4 * 1024 * 1024, "snapshot size limit");

  const folderIndex = new Map(folders.map((folder) => [folder.id, folder]));
  const ids = new Set();
  const positions = new Set();
  function checkNode(record, parent, titleBytes) {
    assert.ok(
      typeof record.id === "string" && uuid.test(record.id) && !ids.has(record.id),
      "invalid or duplicate bookmark identity",
    );
    assert.ok(parent === null || folderIndex.has(parent), "missing bookmark parent");
    assert.ok(
      typeof record.title === "string" &&
        record.title.trim() &&
        Buffer.byteLength(record.title) <= titleBytes,
      "invalid bookmark title",
    );
    assert.ok(
      Number.isSafeInteger(record.position) && record.position >= 0,
      "invalid bookmark placement",
    );
    const position = JSON.stringify([parent, record.position]);
    assert.ok(!positions.has(position), "conflicting sibling positions");
    ids.add(record.id);
    positions.add(position);
  }
  for (const folder of folders) {
    exactKeys(folder, ["id", "title", "parentId", "position"]);
    checkNode(folder, folder.parentId, 256);
  }
  const checked = new Set();
  for (const folder of folders) {
    const ancestors = new Set();
    for (
      let parent = folder.id;
      parent !== null && !checked.has(parent);
      parent = folderIndex.get(parent).parentId
    ) {
      assert.ok(!ancestors.has(parent), "bookmark folder cycle");
      ancestors.add(parent);
    }
    for (const ancestor of ancestors) checked.add(ancestor);
  }
  for (const bookmark of bookmarks) {
    exactKeys(bookmark, ["id", "title", "url", "folderId", "position"]);
    checkNode(bookmark, bookmark.folderId, 4096);
    assert.ok(
      typeof bookmark.url === "string" && Buffer.byteLength(bookmark.url) <= 16384,
      "invalid bookmark URL length",
    );
    const url = new URL(bookmark.url);
    // A fixture never leaves the reserved domain. Production needs its own URL privacy review.
    assert.ok(
      ["https:", "http:"].includes(url.protocol) &&
        url.hostname.endsWith(".invalid") &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash,
      "URL outside synthetic fixture scope",
    );
  }
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const fields = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value);
}
const bytes = (value) => Buffer.from(canonical(value));
const proofOf = (value, key) => sign(null, bytes(value), key).toString("base64");
const validProof = (value, proof, key) =>
  verify(null, bytes(value), key, Buffer.from(proof, "base64"));

function syntheticDevice(name) {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const key = publicKey.export({ format: "pem", type: "spki" });
  const pairing = { profileId, deviceId: name, key };
  let sequence = 0;
  return {
    pairing: { ...pairing, proof: proofOf(pairing, privateKey) },
    send(epoch, action, data = {}, scope = profileId) {
      const request = {
        profileId: scope,
        deviceId: name,
        epoch,
        sequence: ++sequence,
        action,
        data: structuredClone(data),
      };
      return { request, signature: proofOf(request, privateKey) };
    },
  };
}

function mergeSnapshots(base, current, incoming) {
  const conflicts = [];
  const select = (path, old, local, remote) => {
    if (isDeepStrictEqual(old, local)) return remote;
    if (isDeepStrictEqual(old, remote) || isDeepStrictEqual(local, remote)) return local;
    conflicts.push(path);
    return local;
  };
  const merged = structuredClone(current);
  for (const field of settingsFields) {
    merged.settingsBackup.settings[field] = select(
      `settings.${field}`,
      base.settingsBackup.settings[field],
      current.settingsBackup.settings[field],
      incoming.settingsBackup.settings[field],
    );
  }
  for (const collection of ["folders", "bookmarks"]) {
    const maps = [base, current, incoming].map(
      (state) => new Map(state[collection].map((row) => [row.id, row])),
    );
    const identities = new Set(maps.flatMap((map) => [...map.keys()]));
    merged[collection] = [...identities]
      .sort()
      .map((identity) =>
        select(`${collection}.${identity}`, ...maps.map((map) => map.get(identity))),
      )
      .filter(Boolean);
  }
  if (conflicts.length === 0) {
    try {
      validateSnapshot(merged);
    } catch (error) {
      conflicts.push(error.message);
    }
  }
  return { merged, conflicts };
}

// A single trusted in-memory sequencer stands in for storage and transport.
function syntheticArchive(owner, initial) {
  validateSnapshot(initial);
  let epoch = 1;
  const ownerId = owner.pairing.deviceId;
  const members = new Map([
    [ownerId, { key: createPublicKey(owner.pairing.key), sequence: 0, active: true }],
  ]);
  const history = [structuredClone(initial)];
  function revision() {
    return history.length - 1;
  }
  function read() {
    return { revision: revision(), epoch, snapshot: structuredClone(history.at(-1)) };
  }
  function commit(snapshot) {
    if (isDeepStrictEqual(history.at(-1), snapshot))
      return { status: "already-current", ...read() };
    history.push(structuredClone(snapshot));
    return { status: "committed", ...read() };
  }
  function apply(request) {
    const { action, data, deviceId } = request;
    if (action === "read") {
      exactKeys(data, []);
      return read();
    }
    if (action === "propose") {
      exactKeys(data, ["baseRevision", "snapshot"]);
      assert.ok(
        Number.isSafeInteger(data.baseRevision) &&
          data.baseRevision >= 0 &&
          data.baseRevision <= revision(),
        "unknown base revision",
      );
      validateSnapshot(data.snapshot);
      if (data.baseRevision === revision()) return commit(data.snapshot);
      const { merged, conflicts } = mergeSnapshots(
        history[data.baseRevision],
        history.at(-1),
        data.snapshot,
      );
      return conflicts.length
        ? { status: "needs-review", revision: revision(), conflicts }
        : commit(merged);
    }

    assert.equal(deviceId, ownerId, "only the owner may change membership or restore");
    assert.equal(data.confirmed, true, "explicit confirmation required");
    switch (action) {
      case "grant": {
        exactKeys(data, ["confirmed", "pairing"]);
        exactKeys(data.pairing, ["profileId", "deviceId", "key", "proof"]);
        const { proof, ...pairing } = data.pairing;
        assert.equal(pairing.profileId, profileId, "pairing profile mismatch");
        assert.ok(!members.has(pairing.deviceId), "use a new pairing identity");
        const key = createPublicKey(pairing.key);
        assert.equal(key.asymmetricKeyType, "ed25519");
        assert.ok(validProof(pairing, proof, key), "pairing proof invalid");
        members.set(pairing.deviceId, { key, sequence: 0, active: true });
        epoch++;
        return { epoch };
      }
      case "revoke": {
        exactKeys(data, ["confirmed", "deviceId"]);
        const member = members.get(data.deviceId);
        assert.ok(data.deviceId !== ownerId && member?.active, "no active member to revoke");
        member.active = false;
        epoch++;
        return { epoch };
      }
      case "restore": {
        exactKeys(data, ["confirmed", "expectedRevision", "backupRevision"]);
        assert.equal(data.expectedRevision, revision(), "review a fresh restore preview");
        assert.ok(
          Number.isSafeInteger(data.backupRevision) &&
            data.backupRevision >= 0 &&
            data.backupRevision <= revision(),
          "unknown backup revision",
        );
        return commit(history[data.backupRevision]);
      }
      default:
        throw Error("unknown action");
    }
  }
  return {
    get epoch() {
      return epoch;
    },
    accept({ request, signature }) {
      exactKeys(request, ["profileId", "deviceId", "epoch", "sequence", "action", "data"]);
      assert.equal(request.profileId, profileId, "profile mismatch");
      const member = members.get(request.deviceId);
      assert.ok(member?.active, "device is unapproved or revoked");
      assert.ok(validProof(request, signature, member.key), "invalid device signature");
      assert.equal(request.epoch, epoch, "stale membership version");
      assert.ok(
        Number.isSafeInteger(request.sequence) && request.sequence > member.sequence,
        "request already used",
      );
      const result = apply(request);
      member.sequence = request.sequence;
      return result;
    },
  };
}

function fixture() {
  const initial = {
    settingsBackup: {
      format: "zicode-browser-profile-settings",
      schemaVersion: 2,
      settings: { userAgent: null, searchEngine: "bing", verticalTabs: false },
    },
    folders: [
      { id: id(1), title: "收集", parentId: null, position: 1 },
      { id: id(2), title: "空文件夹", parentId: id(1), position: 1 },
    ],
    bookmarks: [
      {
        id: id(3),
        title: "根书签",
        url: "https://root.fixture.invalid/",
        folderId: null,
        position: 0,
      },
      {
        id: id(4),
        title: "资料",
        url: "https://entry.fixture.invalid/",
        folderId: id(1),
        position: 0,
      },
    ],
  };
  const a = syntheticDevice("device-a");
  const b = syntheticDevice("device-b");
  const archive = syntheticArchive(a, initial);
  const send = (device, action, body) => archive.accept(device.send(archive.epoch, action, body));
  const grant = () => send(a, "grant", { confirmed: true, pairing: b.pairing });
  const edit = (device, baseRevision, snapshot) =>
    send(device, "propose", { baseRevision, snapshot });
  const current = () => send(a, "read");
  return { initial, a, b, archive, send, grant, edit, current };
}

test("grant requires owner confirmation and binds the device to this profile", () => {
  const { a, b, archive, send, grant } = fixture();
  assert.throws(() => send(b, "read"), /unapproved/);
  assert.throws(
    () => send(a, "grant", { confirmed: false, pairing: b.pairing }),
    /explicit confirmation/,
  );
  assert.throws(
    () => send(a, "grant", { confirmed: true, pairing: { ...b.pairing, proof: a.pairing.proof } }),
    /pairing proof/,
  );
  grant();
  assert.throws(
    () => archive.accept(b.send(archive.epoch, "read", {}, "other-profile")),
    /profile mismatch/,
  );
  const envelope = b.send(archive.epoch, "read");
  assert.throws(
    () => archive.accept({ ...envelope, request: { ...envelope.request, sequence: 999 } }),
    /invalid device signature/,
  );
  assert.equal(archive.accept(envelope).revision, 0);
  assert.throws(() => archive.accept(envelope), /already used/);
});

test("independent changes merge, retaining stable bookmark identity and tree positions", () => {
  const { initial, a, b, grant, edit, current } = fixture();
  grant();
  const left = structuredClone(initial);
  left.bookmarks[1].title = "设备 A 改名";
  const right = structuredClone(initial);
  right.settingsBackup.settings.searchEngine = "duckDuckGo";
  assert.equal(edit(a, 0, left).revision, 1);
  assert.equal(edit(b, 0, right).revision, 2);
  const { snapshot } = current();
  assert.equal(snapshot.settingsBackup.settings.searchEngine, "duckDuckGo");
  assert.deepEqual(snapshot.bookmarks[1], { ...initial.bookmarks[1], title: "设备 A 改名" });
  assert.deepEqual(snapshot.folders, initial.folders);
});

test("same field and delete versus edit require explicit conflict resolution", () => {
  const { initial, a, b, grant, edit, current } = fixture();
  grant();
  const left = structuredClone(initial);
  left.settingsBackup.settings.searchEngine = "baidu";
  left.bookmarks.pop();
  const right = structuredClone(initial);
  right.settingsBackup.settings.searchEngine = "google";
  right.bookmarks[1].title = "设备 B 改名";
  edit(a, 0, left);
  const conflict = edit(b, 0, right);
  assert.deepEqual(conflict, {
    status: "needs-review",
    revision: 1,
    conflicts: ["settings.searchEngine", `bookmarks.${initial.bookmarks[1].id}`],
  });
  assert.deepEqual(current().snapshot, left);
  const accepted = structuredClone(left);
  accepted.bookmarks.push(right.bookmarks[1]);
  assert.equal(edit(b, conflict.revision, accepted).revision, 2);
});

test("concurrent placement conflict does not store an invalid tree", () => {
  const { initial, a, b, grant, edit, current } = fixture();
  grant();
  const left = structuredClone(initial);
  const right = structuredClone(initial);
  left.bookmarks.push({
    id: id(5),
    title: "A",
    url: "https://a.fixture.invalid/",
    folderId: null,
    position: 2,
  });
  right.bookmarks.push({
    id: id(6),
    title: "B",
    url: "https://b.fixture.invalid/",
    folderId: null,
    position: 2,
  });
  edit(a, 0, left);
  assert.deepEqual(edit(b, 0, right), {
    status: "needs-review",
    revision: 1,
    conflicts: ["conflicting sibling positions"],
  });
  assert.deepEqual(current().snapshot, left);
});

test("revocation rejects queued writes and reads while other devices continue", () => {
  const { a, b, archive, send, grant, current } = fixture();
  grant();
  const c = syntheticDevice("device-c");
  send(a, "grant", { confirmed: true, pairing: c.pairing });
  const oldEpoch = archive.epoch;
  const queued = b.send(oldEpoch, "read");
  const staleMember = c.send(oldEpoch, "read");
  const retainedByB = send(b, "read").snapshot;
  const bDraft = current();
  bDraft.snapshot.settingsBackup.settings.verticalTabs = true;
  const queuedWrite = b.send(oldEpoch, "propose", {
    baseRevision: bDraft.revision,
    snapshot: bDraft.snapshot,
  });
  send(a, "revoke", { confirmed: true, deviceId: "device-b" });
  for (const envelope of [queued, queuedWrite])
    assert.throws(() => archive.accept(envelope), /revoked/);
  assert.throws(() => send(b, "read"), /revoked/);
  assert.throws(() => archive.accept(staleMember), /stale membership/);
  assert.equal(send(c, "read").revision, 0);
  assert.equal(current().snapshot.settingsBackup.settings.verticalTabs, false);
  assert.deepEqual(retainedByB, current().snapshot);
});

test("owner-confirmed restore makes a new revision and never restores revoked memberships", () => {
  const { initial, a, b, send, grant, current, edit } = fixture();
  grant();
  const changed = structuredClone(initial);
  changed.settingsBackup.settings.verticalTabs = true;
  edit(a, 0, changed);
  const restore = { confirmed: true, expectedRevision: 1, backupRevision: 0 };
  assert.throws(() => send(b, "restore", restore), /only the owner/);
  assert.throws(
    () => send(a, "restore", { ...restore, confirmed: false }),
    /explicit confirmation/,
  );
  send(a, "revoke", { confirmed: true, deviceId: "device-b" });
  assert.throws(
    () => send(a, "restore", { ...restore, expectedRevision: 0 }),
    /fresh restore preview/,
  );
  const recovered = send(a, "restore", restore);
  assert.equal(recovered.revision, 2);
  assert.deepEqual(recovered.snapshot, initial);
  assert.throws(() => send(b, "read"), /revoked/);
  assert.equal(
    send(a, "restore", { ...restore, expectedRevision: 2, backupRevision: 1 }).revision,
    3,
  );
  assert.deepEqual(current().snapshot, changed);
});

test("unsupported browser and credential fields are rejected before any write", () => {
  const { initial, a, edit, current } = fixture();
  for (const field of [
    "cookie",
    "password",
    "proxyCredentials",
    "authorization",
    "history",
    "startupMode",
  ]) {
    const invalid = structuredClone(initial);
    invalid.settingsBackup.settings[field] = "synthetic-marker";
    assert.throws(() => edit(a, 0, invalid), /unsupported or missing field/);
  }
  const fullProfile = { ...initial, engineDirectory: "fixture-engine-store" };
  assert.throws(() => edit(a, 0, fullProfile), /unsupported or missing field/);
  const credentialUrl = structuredClone(initial);
  credentialUrl.bookmarks[0].url = "https://synthetic:marker@root.fixture.invalid/";
  assert.throws(() => edit(a, 0, credentialUrl), /outside synthetic fixture scope/);
  assert.deepEqual(current().snapshot, initial);
  assert.equal(current().revision, 0);
});
