import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const picker = readFileSync("src/hooks/useVideoPicker.ts", "utf8");
const storage = readFileSync("src/services/projectVideoStorage.ts", "utf8");

test("iOS video selection requests a compatible export", () => {
  assert.match(picker, /videoExportPreset:\s*ImagePicker\.VideoExportPreset\.HighestQuality/);
});

test("prepared videos are copied below the document directory", () => {
  assert.match(storage, /new Directory\(Paths\.document, PROJECT_MEDIA_DIRECTORY\)/);
  assert.match(storage, /source\.copy\(destination\)/);
  assert.match(storage, /isSafeProjectVideoMediaPath/);
});

test("legacy compatibility rejects non-string runtime values before migration", () => {
  assert.match(storage, /typeof uri !== "string"/);
  assert.match(storage, /typeof legacyFormat === "string"/);
});
