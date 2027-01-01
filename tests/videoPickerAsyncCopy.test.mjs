import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const sourceRoot = path.resolve(process.env.CHOREO_SOURCE_ROOT ?? ".");
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function pickerHarness({ permissionGranted = true, pickerResult = null, copyGate = null, copyError = null, platform = "ios",
  prepareVideoBackup = () => false } = {}) {
  let cursor = 0;
  const slots = [];
  let effects = [];
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useRef(value) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: value };
      return slots[i];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prior = slots[i];
      if (!prior || !deps || deps.some((d, j) => !Object.is(d, prior.deps?.[j]))) {
        slots[i] = { value: fn, deps };
      }
      return slots[i].value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prior = slots[i];
      if (!prior || !deps || deps.some((d, j) => !Object.is(d, prior.deps?.[j]))) {
        slots[i] = { deps, cleanup: prior?.cleanup };
        effects.push({ slot: slots[i], fn });
      }
    },
  };

  const disk = new Map();
  const selections = [];
  let permissionRequests = 0;
  let copyCalls = 0;
  let copySyncCalls = 0;
  const join = (...parts) => parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
  class File {
    constructor(...parts) { this.uri = join(...parts); }
    get exists() { return disk.has(this.uri); }
    async copy(destination) {
      copyCalls += 1;
      if (copyGate) await copyGate.promise;
      if (copyError) throw copyError;
      if (!disk.has(this.uri)) throw new Error(`missing ${this.uri}`);
      disk.set(destination.uri, disk.get(this.uri));
    }
    copySync() {
      copySyncCalls += 1;
      throw new Error("copySync must not be called");
    }
  }
  class Directory {
    constructor(...parts) { this.uri = join(...parts); }
    create() {}
  }
  const Paths = { document: new Directory("file:///documents") };

  const stubs = {
    react,
    "react-native": { Platform: { OS: platform } },
    "expo-image-picker": {
      VideoExportPreset: { HighestQuality: "HighestQuality", Passthrough: "Passthrough" },
      requestMediaLibraryPermissionsAsync: async () => { permissionRequests++; return { granted: permissionGranted }; },
      launchImageLibraryAsync: async (options) => {
        selections.push(options);
        return pickerResult ?? {
          canceled: false,
          assets: [{ uri: "file:///picker/clip.mov", fileName: "clip.mov", duration: 15000, width: 1920, height: 1080 }],
        };
      },
    },
    "expo-file-system": { File, Directory, Paths },
    "expo-modules-core": { requireNativeModule: name => {
      assert.equal(name, "ChoreoPose");
      return { prepareVideoBackup };
    } },
  };

  const cache = new Map();
  function load(file) {
    const filename = path.resolve(sourceRoot, file);
    if (cache.has(filename)) return cache.get(filename).exports;
    const module = { exports: {} };
    cache.set(filename, module);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { esModuleInterop: true, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText;
    const localRequire = (specifier) => {
      if (specifier in stubs) return stubs[specifier];
      if (!specifier.startsWith(".")) return require(specifier);
      const base = path.resolve(path.dirname(filename), specifier);
      const target = [base + ".ts", base + ".tsx", path.join(base, "index.ts")].find(existsSync);
      assert.ok(target, `Missing dependency ${base}`);
      return load(target);
    };
    new Function("require", "module", "exports", output)(localRequire, module, module.exports);
    return module.exports;
  }

  const hook = load("src/hooks/useVideoPicker.ts").useVideoPicker;
  const render = () => {
    cursor = 0;
    effects = [];
    const value = hook();
    effects.forEach(({ slot }) => slot.cleanup?.());
    effects.forEach(({ slot, fn }) => { slot.cleanup = fn(); });
    return value;
  };
  return { render, disk, selections, get permissionRequests() { return permissionRequests; },
    get copyCalls() { return copyCalls; }, get copySyncCalls() { return copySyncCalls; } };
}

test("useVideoPicker keeps isLoading true until async copy completes and uses File.copy()", async () => {
  const gate = deferred();
  const h = pickerHarness({ copyGate: gate });
  h.disk.set("file:///picker/clip.mov", "bytes");

  assert.equal(h.render().isLoading, false);
  const pending = h.render().pickVideo();
  await tick();
  await tick();
  assert.equal(h.copyCalls, 1, "copy() should be in flight");
  assert.equal(h.copySyncCalls, 0, "copySync() must not be used");
  assert.equal(h.render().isLoading, true, "isLoading must remain true while video is copying");

  gate.resolve();
  const result = await pending;
  assert.equal(result.status, "success");
  assert.equal(h.disk.get(result.videoInfo.uri), "bytes");
  assert.equal(h.render().isLoading, false, "isLoading resets after copy finishes");
});

test("iOS blocks the copy when the video backup policy cannot be verified", async () => {
  for (const prepareVideoBackup of [() => undefined, () => { throw new Error("unavailable"); }]) {
    const h = pickerHarness({ prepareVideoBackup });
    h.disk.set("file:///picker/clip.mov", "bytes");
    const result = await h.render().pickVideo();
    assert.equal(result.status, "load_failed");
    assert.equal(result.kind, "copy-failed");
    assert.equal(h.copyCalls, 0);
    assert.equal(h.disk.size, 1);
    assert.equal(h.render().isLoading, false);
  }
});

test("useVideoPicker returns distinguishable copy-failed error when async copy throws", async () => {
  const prevError = console.error;
  console.error = () => {};
  try {
    const gate = deferred();
    const h = pickerHarness({ copyGate: gate, copyError: new Error("iCloud not downloaded") });
    const pending = h.render().pickVideo();
    await tick();
    await tick();
    assert.equal(h.render().isLoading, true);
    gate.resolve();
    const result = await pending;
    assert.equal(result.status, "load_failed");
    assert.equal(result.kind, "copy-failed");
    assert.equal(result.videoInfo, null);
    assert.equal(h.render().isLoading, false);
  } finally {
    console.error = prevError;
  }
});

test("iOS picks only the chosen video without requesting library access, including after denial", async () => {
  for (const permissionGranted of [false, true]) {
    const h = pickerHarness({ permissionGranted });
    h.disk.set("file:///picker/clip.mov", "chosen");
    const result = await h.render().pickVideo();
    assert.equal(result.status, "success");
    assert.equal(h.permissionRequests, 0);
    assert.deepEqual(h.selections, [{ mediaTypes: ["videos"], allowsEditing: false, videoExportPreset: "HighestQuality" }]);
    assert.equal(h.disk.get(result.videoInfo.uri), "chosen");
    assert.equal(h.copyCalls, 1);
    assert.equal(h.render().isLoading, false);
  }
});

test("Android retains the permission gate and resets isLoading when permission is refused", async () => {
  const h = pickerHarness({ permissionGranted: false, platform: "android" });
  const result = await h.render().pickVideo();
  assert.equal(result.status, "permission_denied");
  assert.equal(h.permissionRequests, 1);
  assert.equal(h.selections.length, 0);
  assert.equal(result.kind, "permission-denied");
  assert.equal(result.videoInfo, null);
  assert.equal(h.render().isLoading, false);
});

test("Android still requests access before importing with the Passthrough preset", async () => {
  const h = pickerHarness({ permissionGranted: true, platform: "android" });
  h.disk.set("file:///picker/clip.mov", "chosen");
  const result = await h.render().pickVideo();
  assert.equal(result.status, "success");
  assert.equal(h.permissionRequests, 1);
  assert.deepEqual(h.selections, [{ mediaTypes: ["videos"], allowsEditing: false, videoExportPreset: "Passthrough" }]);
  assert.equal(h.disk.get(result.videoInfo.uri), "chosen");
});

test("web stays unsupported without requesting access, launching a picker, or creating files", async () => {
  const h = pickerHarness({ platform: "web" });
  assert.equal((await h.render().pickVideo()).status, "unsupported");
  assert.equal(h.permissionRequests, 0);
  assert.equal(h.selections.length, 0);
  assert.equal(h.copyCalls, 0);
  assert.equal(h.render().isLoading, false);
});

test("iOS cancellation never requests library access or copies a file", async () => {
  const h = pickerHarness({ permissionGranted: false, pickerResult: { canceled: true, assets: [] } });
  const result = await h.render().pickVideo();
  assert.equal(result.status, "cancel");
  assert.equal(h.permissionRequests, 0);
  assert.equal(h.selections.length, 1);
  assert.equal(h.copyCalls, 0);
  assert.equal(result.videoInfo, null);
  assert.equal(h.render().isLoading, false);
});
