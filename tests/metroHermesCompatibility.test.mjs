import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const babel = require("@babel/core");
const presetPath = require.resolve("babel-preset-expo");
const presetPackage = require("babel-preset-expo/package.json");
const expoPackage = require("expo/package.json");
const sdkMajor = expoPackage.version.split(".")[0];

const source = `
class RuntimeProbe {
  #value = "ready";
  read() {
    return this.#value;
  }
}
`;

const transform = (profile) => babel.transformSync(source, {
  filename: "RuntimeProbe.js",
  babelrc: false,
  configFile: false,
  presets: [[presetPath, { unstable_transformProfile: profile }]],
})?.code;

assert.equal(
  presetPackage.version.startsWith(`${sdkMajor}.`),
  true,
  `Metro must resolve the Expo SDK ${sdkMajor} Babel preset, resolved ${presetPackage.version} from ${presetPath}`,
);

// Since SDK 56 the app runs on Hermes V1, which executes class private fields natively, so the
// preset's hermes-stable profile keeps them. Legacy Hermes (hermes-v0) cannot run them: if the app
// ever opts out of Hermes V1, the bundle has to go through the profile that strips them.
assert.equal(
  transform("hermes-v0")?.includes("#value"),
  false,
  "A legacy Hermes bundle must not retain unsupported class private fields",
);

const appConfig = JSON.parse(readFileSync(new URL("../app.json", import.meta.url), "utf8"));
const buildProperties = (appConfig.expo?.plugins ?? []).find(
  (plugin) => Array.isArray(plugin) && plugin[0] === "expo-build-properties",
);
// expo-build-properties: ios.useHermesV1 overrides the shared top-level useHermesV1 (default true).
const buildConfig = buildProperties?.[1];
assert.notEqual(
  buildConfig?.ios?.useHermesV1 ?? buildConfig?.useHermesV1,
  false,
  "The iOS build must stay on Hermes V1: the hermes-stable bundle keeps class private fields",
);
