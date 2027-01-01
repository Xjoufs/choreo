import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");

test("iOS allows system backup for the primary project store independently of project videos", () => {
  assert.equal(JSON.parse(read("app.json")).expo.ios.infoPlist.RCTAsyncStorageExcludeFromBackup, false);
  const config = JSON.parse(read("modules/choreo-pose/expo-module.config.json"));
  assert.ok(config.ios.appDelegateSubscribers.includes("ChoreoBackupSubscriber"));
  const swift = read("modules/choreo-pose/ios/ProjectMediaBackup.swift");
  assert.match(swift, /current: UserDefaults.standard.bool\(forKey: preference\)/);
  assert.match(swift, /try markExcluded\(!include\)/);
  assert.match(swift, /isExcludedFromBackup == excluded/);
  assert.match(swift, /choreostage-media/);
  assert.match(read("src/services/detectionCache.ts"), /Paths\.cache/);
  assert.match(read("modules/choreo-pose/ios/PoseDebugRecorder.swift"), /\.cachesDirectory/);
});

test("iOS AsyncStorage patch preserves inaccessible records, rejects an invalid manifest and tolerates reinstall", async () => {
  assert.equal(JSON.parse(read("package.json")).scripts.postinstall, "node scripts/fix-async-storage-read.mjs");
  const { fixAsyncStorageRead } = await import("../scripts/fix-async-storage-read.mjs");
  const installed = read("node_modules/@react-native-async-storage/async-storage/ios/RNCAsyncStorage.mm");
  const fixed = fixAsyncStorageRead(installed);
  assert.equal(fixAsyncStorageRead(fixed), fixed);
  assert.throws(() => fixAsyncStorageRead(installed + "// different upstream implementation"), /Recheck/);
  const readFile = fixed.slice(fixed.indexOf("static NSString *RCTReadFile(")).split("\n}")[0];
  assert.doesNotMatch(readFile, /fileExistsAtPath/);
  assert.match(readFile, /NSCocoaErrorDomain/);
  assert.match(readFile, /NSFileReadNoSuchFileError/);
  assert.match(readFile, /NSFileNoSuchFileError/);
  assert.match(readFile, /if \(!entryString\)[\s\S]*Failed to read storage file/);
  assert.match(fixed, /else if \(errorOut && !\*errorOut\) \{\s*\/\/ file does not exist/);
  assert.match(fixed, /if \(!\[parsed isKindOfClass:\[NSMutableDictionary class\]\]\) \{\s*return RCTMakeError\(@"Invalid AsyncStorage manifest\."/);
});

test("iOS AsyncStorage patch stores the parsed manifest only after it passes the dictionary check", async () => {
  const { fixAsyncStorageRead } = await import("../scripts/fix-async-storage-read.mjs");
  const fixed = fixAsyncStorageRead(read("node_modules/@react-native-async-storage/async-storage/ios/RNCAsyncStorage.mm"));
  const setup = fixed.slice(fixed.indexOf("- (NSDictionary *)_ensureSetup")).split("\n}")[0];
  // A JSON scalar (null, 42) left in _manifest would crash removeAllObjects in invalidate and dealloc.
  assert.doesNotMatch(setup, /_manifest = RCTJSONParseMutable/);
  assert.doesNotMatch(setup, /isKindOfClass:\[NSMutableDictionary class\]\]\) \{\s*_manifest/);
  const parse = setup.indexOf("id parsed = RCTJSONParseMutable(serialized, &error);");
  const check = setup.indexOf("if (![parsed isKindOfClass:[NSMutableDictionary class]]) {");
  const reject = setup.indexOf('return RCTMakeError(@"Invalid AsyncStorage manifest.", nil, nil);');
  const store = setup.indexOf("_manifest = parsed;");
  assert.ok(parse >= 0 && parse < check && check < reject && reject < store, "parse, check and reject must come before storing");
  assert.equal(setup.match(/_manifest = parsed;/g).length, 1);
});
