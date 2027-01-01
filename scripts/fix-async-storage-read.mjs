// Applies the reviewed iOS read fix only to the matching AsyncStorage 2.2.x source.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const original = "d6572b20a7e3405db4ceb43b39c28e4d2f3fef65ea7e5ffeea30e06651865c8d";
const fixed = "4aa4056c612ad5569152d1c848470125d6a47bceb5b3a45b289953ed64c67540";
const digest = text => createHash("sha256").update(text).digest("hex");

export function fixAsyncStorageRead(input) {
  const digestBefore = digest(input);
  if (digestBefore === fixed) return input;
  if (digestBefore !== original) throw new Error("Recheck RNCAsyncStorage.mm read behavior before adopting this version.");
  const updated = input
    .replace(/\n    if \(\[\[NSFileManager defaultManager\] fileExistsAtPath:filePath\]\) \{\n([\s\S]*?)\n    \}\n\n    return nil;\n\}/, (_, read) =>
      "\n" + read.replace(/^    /gm, "").replace("NSError *error;", "NSError *error = nil;")
        .replace("if (error) {", [
          "if (!entryString && [error.domain isEqualToString:NSCocoaErrorDomain] &&",
          "        (error.code == NSFileReadNoSuchFileError || error.code == NSFileNoSuchFileError)) {",
          "        return nil;",
          "    }",
          "    if (!entryString) {",
        ].join("\n")) + "\n}")
    .replace(/if \(!_manifest\) \{\n +RCTLogError\(@"Failed to parse manifest [^\n]*\n +_manifest = \[NSMutableDictionary new\];/,
      'if (![_manifest isKindOfClass:[NSMutableDictionary class]]) {\n                return RCTMakeError(@"Invalid AsyncStorage manifest.", nil, nil);')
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
