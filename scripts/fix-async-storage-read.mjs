// Applies the reviewed iOS read fix only to the matching AsyncStorage 2.2.x source.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const original = "d6572b20a7e3405db4ceb43b39c28e4d2f3fef65ea7e5ffeea30e06651865c8d";
const fixed = "5503a6cdbe748ab38c558ec0abf27840cb484397ef05421860d17e101ddf624e";
// Output of the first version of this patch, which stored the parsed manifest before checking its type.
const firstFix = "4aa4056c612ad5569152d1c848470125d6a47bceb5b3a45b289953ed64c67540";
const digest = text => createHash("sha256").update(text).digest("hex");

// Keep the parsed manifest in a local until it is known to be a mutable dictionary. A JSON scalar such as
// null or 42 must never reach _manifest: invalidate and dealloc call removeAllObjects on it.
const checkManifestBeforeStoring = text => text.replace(
  /_manifest = RCTJSONParseMutable\(serialized, &error\);\n( +)if \((?:!_manifest|!\[_manifest isKindOfClass:\[NSMutableDictionary class\]\])\) \{\n[\s\S]*?\n +\}/,
  (_, indent) => [
    "id parsed = RCTJSONParseMutable(serialized, &error);",
    indent + "if (![parsed isKindOfClass:[NSMutableDictionary class]]) {",
    indent + "    return RCTMakeError(@\"Invalid AsyncStorage manifest.\", nil, nil);",
    indent + "}",
    indent + "_manifest = parsed;",
  ].join("\n"));

export function fixAsyncStorageRead(input) {
  const digestBefore = digest(input);
  if (digestBefore === fixed) return input;
  if (digestBefore === firstFix) {
    const upgraded = checkManifestBeforeStoring(input);
    if (digest(upgraded) !== fixed) throw new Error("Unexpected AsyncStorage patch result.");
    return upgraded;
  }
  if (digestBefore !== original) throw new Error("Recheck RNCAsyncStorage.mm read behavior before adopting this version.");
  const updated = checkManifestBeforeStoring(input)
    .replace(/\n    if \(\[\[NSFileManager defaultManager\] fileExistsAtPath:filePath\]\) \{\n([\s\S]*?)\n    \}\n\n    return nil;\n\}/, (_, read) =>
      "\n" + read.replace(/^    /gm, "").replace("NSError *error;", "NSError *error = nil;")
        .replace("if (error) {", [
          "if (!entryString && [error.domain isEqualToString:NSCocoaErrorDomain] &&",
          "        (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError)) {",
          "        return nil;",
          "    }",
          "    if (!entryString) {",
        ].join("\n")) + "\n}")
    .replace("} else {\n                // file does not exist after all", "} else if (errorOut && !*errorOut) {\n                // file does not exist after all");
  if (digest(updated) !== fixed) throw new Error("Unexpected AsyncStorage patch result.");
  return updated;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.platform === "darwin") {
  const file = new URL("../node_modules/@react-native-async-storage/async-storage/ios/RNCAsyncStorage.mm", import.meta.url);
  const input = readFileSync(file, "utf8");
  const result = fixAsyncStorageRead(input);
  if (result !== input) writeFileSync(file, result);
}
