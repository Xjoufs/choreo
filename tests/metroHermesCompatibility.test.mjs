import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const babel = require("@babel/core");
const presetPath = require.resolve("babel-preset-expo");
const presetPackage = require("babel-preset-expo/package.json");

const source = `
class RuntimeProbe {
  #value = "ready";
  read() {
    return this.#value;
  }
}
`;

const transformed = babel.transformSync(source, {
  filename: "RuntimeProbe.js",
  babelrc: false,
  configFile: false,
  presets: [[presetPath, { unstable_transformProfile: "hermes-stable" }]],
})?.code;

assert.equal(
  presetPackage.version.startsWith("54."),
  true,
  `Metro must resolve the Expo SDK 54 Babel preset, resolved ${presetPackage.version} from ${presetPath}`,
);
assert.equal(
  transformed?.includes("#value"),
  false,
  "The iOS Hermes bundle must not retain unsupported class private fields",
);
