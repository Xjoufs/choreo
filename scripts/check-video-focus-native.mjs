import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function pass(id, label, detail) {
  return { id, label, ok: true, detail };
}

function fail(id, label, detail, fix) {
  return { id, label, ok: false, detail, fix };
}

async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

export function stripSwiftComments(source) {
  let result = "";

  for (let index = 0; index < source.length; index += 1) {
    if (source.startsWith("//", index)) {
      while (index < source.length && source[index] !== "\n") {
        result += " ";
        index += 1;
      }
      result += source[index] ?? "";
      continue;
    }

    if (source.startsWith("/*", index)) {
      let depth = 1;
      result += "  ";
      index += 2;
      while (index < source.length && depth > 0) {
        if (source.startsWith("/*", index)) {
          depth += 1;
          result += "  ";
          index += 2;
        } else if (source.startsWith("*/", index)) {
          depth -= 1;
          result += "  ";
          index += 2;
        } else {
          result += source[index] === "\n" ? "\n" : " ";
          index += 1;
        }
      }
      index -= 1;
      continue;
    }

    if (source[index] === '"') {
      const multiline = source.startsWith('"""', index);
      const delimiter = multiline ? '"""' : '"';
      do {
        result += source[index];
        index += 1;
        if (!multiline && source[index - 1] === "\\" && index < source.length) {
          result += source[index];
          index += 1;
        }
      } while (index < source.length && !source.startsWith(delimiter, index));
      if (index < source.length) {
        result += delimiter;
        index += delimiter.length - 1;
      } else {
        index -= 1;
      }
      continue;
    }

    result += source[index];
  }

  return result;
}

function maskSwiftStringLiterals(source) {
  let result = "";

  for (let index = 0; index < source.length; index += 1) {
    if (source[index] !== '"') {
      result += source[index];
      continue;
    }

    const multiline = source.startsWith('"""', index);
    const delimiter = multiline ? '"""' : '"';
    do {
      result += source[index] === "\n" ? "\n" : " ";
      index += 1;
      if (!multiline && source[index - 1] === "\\" && index < source.length) {
        result += source[index] === "\n" ? "\n" : " ";
        index += 1;
      }
    } while (index < source.length && !source.startsWith(delimiter, index));
    for (let delimiterIndex = 0; delimiterIndex < delimiter.length && index < source.length; delimiterIndex += 1) {
      result += source[index] === "\n" ? "\n" : " ";
      index += 1;
    }
    index -= 1;
  }

  return result;
}

const TASK7_SWIFT_STRING_TOKENS = new Map(
  [
    "source",
    "9:16",
    "mosaic",
    "exportVideo",
    "deleteJob",
    "onProgress",
    "CIPixellate",
    ".partial.mp4",
    "\\(jobId).partial.mp4",
    "\\(jobId).mp4",
    "\\(request.jobId).partial.mp4",
    "\\(request.jobId).mp4",
    "frame-face-\\(index)",
  ].map((value) => [value, `\u0000TASK7_SWIFT_STRING_${value}\u0000`]),
);
const TASK7_GENERIC_SWIFT_STRING_TOKEN = "\u0000TASK7_SWIFT_STRING_OTHER\u0000";

function task7SwiftStringToken(value) {
  return TASK7_SWIFT_STRING_TOKENS.get(value) ?? TASK7_GENERIC_SWIFT_STRING_TOKEN;
}

function task7SwiftStringPattern(value) {
  return task7SwiftStringToken(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function canonicalizeTask7SwiftSource(source) {
  let result = "";

  for (let index = 0; index < source.length; index += 1) {
    if (source.startsWith("//", index)) {
      while (index < source.length && source[index] !== "\n") {
        result += " ";
        index += 1;
      }
      result += source[index] ?? "";
      continue;
    }

    if (source.startsWith("/*", index)) {
      let depth = 1;
      result += "  ";
      index += 2;
      while (index < source.length && depth > 0) {
        if (source.startsWith("/*", index)) {
          depth += 1;
          result += "  ";
          index += 2;
        } else if (source.startsWith("*/", index)) {
          depth -= 1;
          result += "  ";
          index += 2;
        } else {
          result += source[index] === "\n" ? "\n" : " ";
          index += 1;
        }
      }
      index -= 1;
      continue;
    }

    let hashCount = 0;
    while (source[index + hashCount] === "#") hashCount += 1;
    const quoteIndex = index + hashCount;
    if (source[quoteIndex] !== '"') {
      result += source[index];
      continue;
    }

    const multiline = source.startsWith('"""', quoteIndex);
    const openingLength = hashCount + (multiline ? 3 : 1);
    const closingDelimiter = `${multiline ? '"""' : '"'}${"#".repeat(hashCount)}`;
    const contentStart = index + openingLength;
    let cursor = contentStart;
    let closed = false;

    while (cursor < source.length) {
      if (source.startsWith(closingDelimiter, cursor)) {
        closed = true;
        break;
      }
      if (!multiline && hashCount === 0 && source[cursor] === "\\") {
        cursor += Math.min(2, source.length - cursor);
        continue;
      }
      if (!multiline && source[cursor] === "\n") break;
      cursor += 1;
    }

    const tokenEnd = closed ? cursor + closingDelimiter.length : cursor;
    const token = source.slice(index, tokenEnd);
    if (multiline) {
      result += token.replace(/[^\n]/g, " ");
    } else if (closed && hashCount === 0) {
      result += task7SwiftStringToken(source.slice(contentStart, cursor));
    } else {
      result += TASK7_GENERIC_SWIFT_STRING_TOKEN;
    }
    index = Math.max(index, tokenEnd - 1);
  }

  return result;
}

function maskNestedSwiftBlocks(source) {
  let result = "";
  let depth = 0;

  for (const character of source) {
    if (character === "{") {
      depth += 1;
      result += " ";
    } else if (character === "}") {
      depth = Math.max(0, depth - 1);
      result += " ";
    } else {
      result += depth === 0 || character === "\n" ? character : " ";
    }
  }

  return result;
}

function extractBalancedBody(source, openIndex, open = "{", close = "}") {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === open) depth += 1;
    if (source[index] === close) depth -= 1;
    if (depth === 0) return { start: openIndex + 1, end: index };
  }
  return null;
}

function findNamedCall(source, maskedSource, name, expectedFirstArgument) {
  const matcher = new RegExp(`\\b${name}\\s*\\(`, "g");
  for (const match of maskedSource.matchAll(matcher)) {
    const openIndex = maskedSource.indexOf("(", match.index);
    const bounds = extractBalancedBody(maskedSource, openIndex, "(", ")");
    if (!bounds) continue;
    const argumentsText = source.slice(bounds.start, bounds.end).trim();
    const argumentMatcher = /^"([^"\\]*(?:\\.[^"\\]*)*)"/.exec(argumentsText);
    if (argumentMatcher?.[1] === expectedFirstArgument) {
      return { closeIndex: bounds.end };
    }
  }
  return null;
}

function hasRequiredCapabilityDictionary(source, maskedSource) {
  const requirements = [
    /"platform"\s*:\s*"ios"/,
    /"engine"\s*:\s*"apple-vision-2d"/,
    /"maxDurationSeconds"\s*:\s*600\b/,
    /"maxInputLongEdge"\s*:\s*4096\b/,
    /"maxOutputLongEdge"\s*:\s*2560\b/,
    /"aspectRatios"\s*:\s*\[\s*"source"\s*,\s*"9:16"\s*\]/,
    /"processingLocation"\s*:\s*"on-device"/,
  ];

  for (let index = maskedSource.indexOf("["); index !== -1; index = maskedSource.indexOf("[", index + 1)) {
    const bounds = extractBalancedBody(maskedSource, index, "[", "]");
    if (bounds) {
      const dictionary = source.slice(index, bounds.end + 1);
      if (requirements.every((requirement) => requirement.test(dictionary))) return true;
    }
  }
  return false;
}

function hasScopedSwiftCapabilities(swiftModule) {
  const source = stripSwiftComments(swiftModule);
  const maskedSource = maskSwiftStringLiterals(source);
  const classMatch = /\bclass\s+ChoreoVideoFocusModule\s*:\s*Module\b[^\{]*\{/.exec(maskedSource);
  if (!classMatch) return false;

  const classOpen = classMatch.index + classMatch[0].lastIndexOf("{");
  const classBounds = extractBalancedBody(maskedSource, classOpen);
  if (!classBounds) return false;

  const classSource = source.slice(classBounds.start, classBounds.end);
  const classMaskedSource = maskedSource.slice(classBounds.start, classBounds.end);
  const definitionMatch = /\bfunc\s+definition\s*\(\s*\)[^\{]*\{/.exec(classMaskedSource);
  if (!definitionMatch) return false;

  const definitionOpen = definitionMatch.index + definitionMatch[0].lastIndexOf("{");
  const definitionBounds = extractBalancedBody(classMaskedSource, definitionOpen);
  if (!definitionBounds) return false;

  const definitionSource = classSource.slice(definitionBounds.start, definitionBounds.end);
  const definitionMaskedSource = classMaskedSource.slice(definitionBounds.start, definitionBounds.end);
  if (!findNamedCall(definitionSource, definitionMaskedSource, "Name", "ChoreoVideoFocus")) return false;

  const capabilityCall = findNamedCall(
    definitionSource,
    definitionMaskedSource,
    "AsyncFunction",
    "getCapabilities",
  );
  if (!capabilityCall) return false;

  let closureOpen = capabilityCall.closeIndex + 1;
  while (/\s/.test(definitionMaskedSource[closureOpen] ?? "")) closureOpen += 1;
  if (definitionMaskedSource[closureOpen] !== "{") return false;

  const closureBounds = extractBalancedBody(definitionMaskedSource, closureOpen);
  if (!closureBounds) return false;
  const closureSource = definitionSource.slice(closureBounds.start, closureBounds.end);
  const closureMaskedSource = definitionMaskedSource.slice(closureBounds.start, closureBounds.end);
  return hasRequiredCapabilityDictionary(closureSource, closureMaskedSource);
}

function extractSwiftDeclaration(source, declarationPattern) {
  const uncommented = stripSwiftComments(source ?? "");
  const masked = maskSwiftStringLiterals(uncommented);
  const match = declarationPattern.exec(masked);
  if (!match) return null;
  const openIndex = match.index + match[0].lastIndexOf("{");
  const bounds = extractBalancedBody(masked, openIndex);
  if (!bounds) return null;
  return {
    source: uncommented.slice(bounds.start, bounds.end),
    masked: masked.slice(bounds.start, bounds.end),
  };
}

function extractSwiftType(source, typeName, kind = "(?:class|struct|enum)") {
  return extractSwiftDeclaration(
    source,
    new RegExp(`\\b${kind}\\s+${typeName}\\b[^\\{]*\\{`),
  );
}

function extractSwiftFunction(type, functionName) {
  if (!type) return null;
  return extractSwiftDeclaration(
    type.source,
    new RegExp(`\\bfunc\\s+${functionName}\\b[^\\{]*\\{`),
  );
}

function extractSwiftInitializer(type) {
  if (!type) return null;
  return extractSwiftDeclaration(type.source, /\binit\s*\([^\{]*\{/);
}

function hasPatterns(source, patterns) {
  return patterns.every((pattern) => pattern.test(source));
}

function hasFocusModels(focusModels) {
  const typeRequirements = [
    ["FocusPoint", "struct", [/\blet\s+x\s*:\s*Double\b/, /\blet\s+y\s*:\s*Double\b/]],
    ["FocusBBox", "struct", [/\blet\s+x1\s*:\s*Double\b/, /\blet\s+y1\s*:\s*Double\b/, /\blet\s+x2\s*:\s*Double\b/, /\blet\s+y2\s*:\s*Double\b/]],
    ["FocusTrackingState", "enum", [/\bcase\s+new\b/, /\btracked\b/, /\breacquired\b/, /\blost\b/]],
    ["FocusReviewReason", "enum", [/target_lost/, /identity_uncertain/, /target_face_uncertain/, /face_track_gap/]],
    ["FocusBodyObservation", "struct", [/\bbbox\s*:\s*FocusBBox\b/, /\bconfidence\s*:\s*Double\b/]],
    ["FocusFaceObservation", "struct", [/\bbbox\s*:\s*FocusBBox\b/, /\bconfidence\s*:\s*Double\b/]],
    ["FocusTargetSample", "struct", [/\btimeMs\s*:\s*Int\b/, /\bbbox\s*:\s*FocusBBox\b/, /\bconfidence\s*:\s*Double\b/, /\bstate\s*:\s*FocusTrackingState\b/]],
    ["FocusFaceMaskSample", "struct", [/\btrackId\s*:\s*String\b/, /\btimeMs\s*:\s*Int\b/, /\bbbox\s*:\s*FocusBBox\b/, /\btargetAssociation\s*:\s*Bool\b/]],
    ["FocusReviewInterval", "struct", [/\bstartMs\s*:\s*Int\b/, /\bendMs\s*:\s*Int\b/, /\breason\s*:\s*FocusReviewReason\b/, /\bresolved\s*:\s*Bool\b/, /\bmandatory\s*:\s*Bool\b/]],
    ["FocusManifest", "struct", [/\bversion\s*:\s*Int\b/, /\bsourceUri\s*:\s*String\b/, /\bsampleFps\s*:\s*Double\b/, /\btargetSamples\s*:\s*\[FocusTargetSample\]/, /\bfaceSamples\s*:\s*\[FocusFaceMaskSample\]/, /\breviewIntervals\s*:\s*\[FocusReviewInterval\]/]],
  ];

  return typeRequirements.every(([name, kind, patterns]) => {
    const type = extractSwiftType(focusModels, name, kind);
    return type && /\bCodable\b/.test(stripSwiftComments(focusModels)) && hasPatterns(type.source, patterns);
  });
}

function hasVisionDetector(focusVisionDetector) {
  const detector = extractSwiftType(focusVisionDetector, "FocusVisionDetector", "class");
  const detect = extractSwiftFunction(detector, "detect");
  const bodyObservation = extractSwiftFunction(detector, "bodyObservation");
  const conversion = extractSwiftFunction(detector, "topLeftBBox");
  return Boolean(
    detector &&
      detect &&
      bodyObservation &&
      conversion &&
      hasPatterns(detect.source, [
        /VNDetectHumanBodyPoseRequest\s*\(\s*\)/,
        /VNDetectFaceRectanglesRequest\s*\(\s*\)/,
        /VNImageRequestHandler\s*\(\s*cgImage\s*:\s*image\b/,
        /perform\s*\(\s*\[\s*bodyRequest\s*,\s*faceRequest\s*\]\s*\)/,
        /observation\.confidence\s*>\s*0\.1\b/,
        /topLeftBBox\s*\(\s*from\s*:\s*observation\.boundingBox\s*\)/,
      ]) &&
      hasPatterns(bodyObservation.source, [
        /point\.confidence\s*>=\s*0\.2\b/,
        /guard\s+usablePoints\.count\s*>=\s*6\b/,
        /topLeftBBox\s*\(\s*from\s*:\s*rectangle\s*\)/,
      ]) &&
      hasPatterns(conversion.source, [
        /x1\s*:\s*Double\s*\(\s*rectangle\.minX\s*\)/,
        /y1\s*:\s*Double\s*\(\s*1\.0\s*-\s*rectangle\.maxY\s*\)/,
        /x2\s*:\s*Double\s*\(\s*rectangle\.maxX\s*\)/,
        /y2\s*:\s*Double\s*\(\s*1\.0\s*-\s*rectangle\.minY\s*\)/,
      ])
  );
}

function hasAnalysisGenerator(focusAnalyzer) {
  const analyzer = extractSwiftType(focusAnalyzer, "FocusAnalyzer", "class");
  const analyze = extractSwiftFunction(analyzer, "analyze");
  return Boolean(analyze && hasPatterns(analyze.source, [
    /AVURLAsset\s*\(\s*url\s*:\s*sourceURL\s*\)/,
    /AVAssetImageGenerator\s*\(\s*asset\s*:\s*asset\s*\)/,
    /generator\.maximumSize\s*=\s*CGSize\s*\(\s*width\s*:\s*1280\s*,\s*height\s*:\s*720\s*\)/,
    /generator\.appliesPreferredTrackTransform\s*=\s*true\b/,
    /requestedTimeToleranceBefore\s*=\s*CMTime\s*\(\s*seconds\s*:\s*0\.02\s*,\s*preferredTimescale\s*:\s*600\s*\)/,
    /requestedTimeToleranceAfter\s*=\s*CMTime\s*\(\s*seconds\s*:\s*0\.02\s*,\s*preferredTimescale\s*:\s*600\s*\)/,
  ]));
}

function hasAnalysisSelection(focusModels, focusAnalyzer) {
  const requestType = extractSwiftType(focusModels, "FocusAnalysisRequest", "struct");
  const requestInitializer = extractSwiftInitializer(requestType);
  const analyzer = extractSwiftType(focusAnalyzer, "FocusAnalyzer", "class");
  const analyze = extractSwiftFunction(analyzer, "analyze");
  const process = extractSwiftFunction(analyzer, "process");
  return Boolean(
    requestInitializer &&
      analyze &&
      process &&
      hasPatterns(requestInitializer.source, [
        /durationMs\b/,
        /targetTimestampMs\b/,
        /targetPoint\b/,
        /min\s*\(\s*max\s*\(\s*requestedSampleFps\s*,\s*5\.0\s*\)\s*,\s*10\.0\s*\)/,
        /durationValue\s*<=\s*600_000\.0\b/,
        /\(0\.0\.\.\.1\.0\)\.contains\s*\(\s*targetPoint\.x\s*\)/,
        /\(0\.0\.\.\.1\.0\)\.contains\s*\(\s*targetPoint\.y\s*\)/,
      ]) &&
      hasPatterns(analyze.source, [
        /targetImage\s*=\s*try\s+copyImage\s*\(\s*generator\s*:\s*generator\s*,\s*timeMs\s*:\s*request\.targetTimestampMs\s*\)/,
        /filter\s*\{\s*\$0\.bbox\.contains\s*\(\s*request\.targetPoint\s*\)\s*\}/,
        /max\s*\{\s*\$0\.confidence\s*<\s*\$1\.confidence\s*\}/,
        /FocusAnalyzerError\.targetNotFound\b/,
        /let\s+forwardTimes\b/,
        /let\s+backwardTimes\b/,
        /times\s*:\s*forwardTimes\b/,
        /times\s*:\s*backwardTimes\b/,
        /processedFrames\s*:\s*processedFrameCount\b/,
      ]) &&
      hasPatterns(process.source, [
        /processedFrameCount\s*\+=\s*1\b/,
        /FocusProgressEvent\s*\(/,
        /processedFrames\s*:\s*processedFrameCount\b/,
        /totalFrames\s*:\s*totalFrames\b/,
      ])
  );
}

function hasRequestNumberSafety(focusModels) {
  const requestType = extractSwiftType(focusModels, "FocusAnalysisRequest", "struct");
  const initializer = extractSwiftInitializer(requestType);
  if (!initializer) return false;

  const source = initializer.source;
  const durationFinite = source.indexOf("durationValue.isFinite");
  const durationPositive = source.indexOf("durationValue > 0.0");
  const durationMaximum = source.indexOf("durationValue <= 600_000.0");
  const timestampFinite = source.indexOf("timestampValue.isFinite");
  const timestampMinimum = source.indexOf("timestampValue >= 0.0");
  const timestampMaximum = source.indexOf("timestampValue <= 600_000.0");
  const durationConversion = source.indexOf("Int(durationValue.rounded())");
  const timestampConversion = source.indexOf("Int(timestampValue.rounded())");

  return [durationFinite, durationPositive, durationMaximum].every((index) => index >= 0 && index < durationConversion) &&
    [timestampFinite, timestampMinimum, timestampMaximum].every((index) => index >= 0 && index < timestampConversion) &&
    durationConversion >= 0 &&
    timestampConversion >= 0 &&
    !/Double\s*\(\s*Int\.(?:min|max)\s*\)/.test(source);
}

function hasActualMediaDuration(focusModels, focusAnalyzer) {
  const requestType = extractSwiftType(focusModels, "FocusAnalysisRequest", "struct");
  const normalization = extractSwiftFunction(requestType, "withActualDurationMs");
  const analyzer = extractSwiftType(focusAnalyzer, "FocusAnalyzer", "class");
  const analyze = extractSwiftFunction(analyzer, "analyze");
  const durationHelper = extractSwiftFunction(analyzer, "actualDurationMilliseconds");
  const process = extractSwiftFunction(analyzer, "process");
  const newManifest = extractSwiftFunction(analyzer, "newManifest");
  if (!normalization || !analyze || !durationHelper || !process || !newManifest) return false;

  const actualDurationRead = analyze.source.indexOf("actualDurationMilliseconds(asset: asset)");
  const targetValidation = analyze.source.indexOf("requestedRequest.targetTimestampMs < actualDurationMs");
  const lastSampleBoundary = analyze.source.indexOf("let lastSampleTimeMs = max(0, actualDurationMs - 1)");
  const canonicalRequest = analyze.source.indexOf("let request = requestedRequest.withActualDurationMs(actualDurationMs)");
  const canonicalTail = canonicalRequest >= 0 ? analyze.source.slice(canonicalRequest) : "";

  return actualDurationRead >= 0 &&
    targetValidation > actualDurationRead &&
    lastSampleBoundary > targetValidation &&
    canonicalRequest > lastSampleBoundary &&
    !/requestedRequest\.durationMs\b/.test(canonicalTail) &&
    hasPatterns(normalization.source, [
      /durationMs\s*:\s*actualDurationMs\b/,
      /targetTimestampMs\s*:\s*targetTimestampMs\b/,
      /sampleFps\s*:\s*sampleFps\b/,
    ]) &&
    hasPatterns(durationHelper.source, [
      /let\s+durationSeconds\s*=\s*CMTimeGetSeconds\s*\(\s*asset\.duration\s*\)/,
      /durationSeconds\.isFinite/,
      /durationSeconds\s*>\s*0\.0\b/,
      /durationSeconds\s*<=\s*600\.0\b/,
      /rounded\s*\(\s*\.toNearestOrAwayFromZero\s*\)/,
      /durationMilliseconds\.isFinite/,
      /durationMilliseconds\s*<=\s*600_000\.0\b/,
      /return\s+Int\s*\(\s*durationMilliseconds\s*\)/,
    ]) &&
    hasPatterns(analyze.source, [
      /through\s*:\s*lastSampleTimeMs\b/,
      /through\s*:\s*0\b/,
      /newManifest\s*\([\s\S]*request\s*:\s*request\b/,
      /durationMs\s*:\s*request\.durationMs\b/,
      /let\s+analysisURL\s*=\s*try\s+writeCheckpoint[\s\S]*processedFrames\s*:\s*totalFrames[\s\S]*durationMs\s*:\s*request\.durationMs/,
    ]) &&
    !/through\s*:\s*request\.durationMs\b/.test(analyze.source) &&
    /durationMs\s*:\s*request\.durationMs\b/.test(process.source) &&
    hasPatterns(newManifest.source, [
      /durationMs\s*:\s*request\.durationMs\b/,
      /checkpointMetadata\s*:\s*FocusCheckpointMetadata\s*\(\s*request\s*:\s*request\s*\)/,
    ]);
}

function hasManifestCheckpoint(focusModels, focusManifestStore, focusAnalyzer) {
  const metadata = extractSwiftType(focusModels, "FocusCheckpointMetadata", "struct");
  const matches = extractSwiftFunction(metadata, "matches");
  const store = extractSwiftType(focusManifestStore, "FocusManifestStore", "class");
  const write = extractSwiftFunction(store, "writeCheckpoint");
  const directory = extractSwiftFunction(store, "jobDirectory");
  const hasModuleInternalJobDirectory = /^\s*func\s+jobDirectory\s*\(\s*jobId\s*:\s*String\s*\)\s*throws\s*->\s*URL\s*\{/m.test(store?.masked ?? "");
  const analyzer = extractSwiftType(focusAnalyzer, "FocusAnalyzer", "class");
  const analyze = extractSwiftFunction(analyzer, "analyze");
  const process = extractSwiftFunction(analyzer, "process");
  const newManifest = extractSwiftFunction(analyzer, "newManifest");
  return Boolean(
    matches && write && directory && hasModuleInternalJobDirectory && analyze && process && newManifest &&
      hasPatterns(matches.source, [
        /sourceUri\s*==\s*request\.uri\b/,
        /durationMs\s*==\s*request\.durationMs\b/,
        /targetTimestampMs\s*==\s*request\.targetTimestampMs\b/,
        /targetPoint\s*==\s*request\.targetPoint\b/,
        /sampleFps\s*==\s*request\.sampleFps\b/,
      ]) &&
      hasPatterns(write.source, [
        /analysis\.json/,
        /analysis\.next\.json/,
        /JSONEncoder\s*\(\s*\)/,
        /replaceItemAt\s*\(/,
      ]) &&
      hasPatterns(directory.source, [
        /applicationSupportDirectory/,
        /video-focus/,
        /appendingPathComponent\s*\(\s*jobId\b/,
      ]) &&
      /metadata\.matches\s*\(\s*request\s*\)/.test(analyze.source) &&
      /processedFrameCount\s*%\s*50\s*==\s*0\b/.test(process.source) &&
      /version\s*:\s*1\b/.test(newManifest.source)
  );
}

function hasCancellation(focusManifestStore, focusJobRegistry, focusAnalyzer) {
  const registry = extractSwiftType(focusJobRegistry, "FocusJobRegistry", "class");
  const cancel = extractSwiftFunction(registry, "cancel");
  const isCancelled = extractSwiftFunction(registry, "isCancelled");
  const store = extractSwiftType(focusManifestStore, "FocusManifestStore", "class");
  const removeTransient = extractSwiftFunction(store, "removeTransientOutputs");
  const analyzer = extractSwiftType(focusAnalyzer, "FocusAnalyzer", "class");
  const analyze = extractSwiftFunction(analyzer, "analyze");
  const process = extractSwiftFunction(analyzer, "process");
  const writeCheckpoint = extractSwiftFunction(analyzer, "writeCheckpoint");
  return Boolean(
    registry && cancel && isCancelled && removeTransient && analyze && process && writeCheckpoint &&
      /NSLock\s*\(\s*\)/.test(registry.source) &&
      hasPatterns(cancel.source, [/lock\.lock\s*\(\s*\)/, /lock\.unlock\s*\(\s*\)/, /cancelledJobIds\.insert\s*\(\s*jobId\s*\)/]) &&
      hasPatterns(isCancelled.source, [/lock\.lock\s*\(\s*\)/, /lock\.unlock\s*\(\s*\)/, /cancelledJobIds\.contains\s*\(\s*jobId\s*\)/]) &&
      hasPatterns(removeTransient.source, [/analysis\.next\.json/, /preview/, /partial/, /removeItem\s*\(\s*at\s*:/]) &&
      /checkCancellationBeforeDecode\s*\(\s*jobId\s*:\s*request\.jobId\s*\)/.test(analyze.source) &&
      /checkCancellationBeforeDecode\s*\(\s*jobId\s*:\s*request\.jobId\s*\)[\s\S]*copyImage\s*\(/.test(process.source) &&
      /writeCheckpoint\s*\(\s*manifest\s*,\s*jobId\s*:\s*request\.jobId\s*\)/.test(process.source) &&
      /writeCheckpoint\s*\(\s*manifest\s*,\s*jobId\s*:\s*request\.jobId\s*\)/.test(analyze.source) &&
      /checkCancellationBeforeCheckpoint\s*\(\s*jobId\s*:\s*jobId\s*\)[\s\S]*manifestStore\.writeCheckpoint\s*\(/.test(writeCheckpoint.source)
  );
}

function hasSingleFlightIO(focusModels, focusManifestStore, focusJobRegistry, focusAnalyzer, swiftModule) {
  const registry = extractSwiftType(focusJobRegistry, "FocusJobRegistry", "class");
  const begin = extractSwiftFunction(registry, "begin");
  const finish = extractSwiftFunction(registry, "finish");
  const withJobIOLock = extractSwiftFunction(registry, "withJobIOLock");
  const analyzer = extractSwiftType(focusAnalyzer, "FocusAnalyzer", "class");
  const analyze = extractSwiftFunction(analyzer, "analyze");
  const writeCheckpoint = extractSwiftFunction(analyzer, "writeCheckpoint");
  const store = extractSwiftType(focusManifestStore, "FocusManifestStore", "class");
  const removeTransient = extractSwiftFunction(store, "removeTransientOutputs");
  const moduleType = extractSwiftType(swiftModule, "ChoreoVideoFocusModule", "class");
  const definition = extractSwiftFunction(moduleType, "definition");
  if (!registry || !begin || !finish || !withJobIOLock || !analyze || !writeCheckpoint || !removeTransient || !definition) {
    return false;
  }

  const cancelCall = findNamedCall(definition.source, definition.masked, "AsyncFunction", "cancelJob");
  const cancelClosure = trailingClosure(definition.source, definition.masked, cancelCall);
  if (!cancelClosure) return false;

  const activeGuard = begin.source.indexOf("guard !activeJobIds.contains(jobId) else");
  const duplicateError = begin.source.indexOf("FocusAnalyzerError.jobAlreadyRunning");
  const cancellationGuard = begin.source.indexOf("guard cancelledJobIds.remove(jobId) == nil else");
  const cancellationError = begin.source.indexOf("FocusAnalyzerError.cancelled");
  const activeInsert = begin.source.indexOf("activeJobIds.insert(jobId)");
  const globalUnlock = withJobIOLock.source.indexOf("lock.unlock()");
  const ioLock = withJobIOLock.source.indexOf("jobIOLock.lock()");
  const operation = withJobIOLock.source.indexOf("return try operation()");
  const writeLock = writeCheckpoint.source.indexOf("jobRegistry.withJobIOLock(jobId: jobId)");
  const cancellationRecheck = writeCheckpoint.source.indexOf("try checkCancellationBeforeCheckpoint(jobId: jobId)");
  const manifestWrite = writeCheckpoint.source.indexOf("manifestStore.writeCheckpoint(manifest)");
  const cancelMark = cancelClosure.indexOf("self.jobRegistry.cancel(jobId: jobId)");
  const cleanupLock = cancelClosure.indexOf("self.jobRegistry.withJobIOLock(jobId: jobId)");
  const cleanup = cancelClosure.indexOf("self.manifestStore.removeTransientOutputs(jobId: jobId)");

  return /private\s+var\s+activeJobIds\s*=\s*Set<String>\s*\(\s*\)/.test(registry.source) &&
    /private\s+var\s+jobIOLocks\s*:\s*\[String\s*:\s*NSLock\]\s*=\s*\[:\]/.test(registry.source) &&
    activeGuard >= 0 && duplicateError > activeGuard &&
    cancellationGuard > duplicateError && cancellationError > cancellationGuard &&
    activeInsert > cancellationError &&
    /activeJobIds\.remove\s*\(\s*jobId\s*\)/.test(finish.source) &&
    /func\s+withJobIOLock<T>/.test(focusJobRegistry) &&
    globalUnlock >= 0 && ioLock > globalUnlock && operation > ioLock &&
    /try\s+jobRegistry\.begin\s*\(\s*jobId\s*:\s*requestedRequest\.jobId\s*\)/.test(analyze.source) &&
    /defer\s*\{\s*jobRegistry\.finish\s*\(\s*jobId\s*:\s*requestedRequest\.jobId\s*\)\s*\}/.test(analyze.source) &&
    writeLock >= 0 && cancellationRecheck > writeLock && manifestWrite > cancellationRecheck &&
    cancelMark >= 0 && cleanupLock > cancelMark && cleanup > cleanupLock &&
    !/"analysis\.json"/.test(removeTransient.source) &&
    !/\bsource(?:Uri|URL)\b/.test(removeTransient.source) &&
    /jobAlreadyRunning/.test(focusModels) &&
    /job_already_running/.test(focusModels);
}

function trailingClosure(source, maskedSource, call) {
  if (!call) return null;
  let openIndex = call.closeIndex + 1;
  while (/\s/.test(maskedSource[openIndex] ?? "")) openIndex += 1;
  if (maskedSource[openIndex] !== "{") return null;
  const bounds = extractBalancedBody(maskedSource, openIndex);
  return bounds ? source.slice(bounds.start, bounds.end) : null;
}

function hasAnalysisBridge(swiftModule) {
  const moduleType = extractSwiftType(swiftModule, "ChoreoVideoFocusModule", "class");
  const definition = extractSwiftFunction(moduleType, "definition");
  if (!definition) return false;
  const analyzeCall = findNamedCall(definition.source, definition.masked, "AsyncFunction", "analyzeVideo");
  const cancelCall = findNamedCall(definition.source, definition.masked, "AsyncFunction", "cancelJob");
  const analyzeClosure = trailingClosure(definition.source, definition.masked, analyzeCall);
  const cancelClosure = trailingClosure(definition.source, definition.masked, cancelCall);
  return Boolean(
    findNamedCall(definition.source, definition.masked, "Events", "onProgress") &&
      analyzeClosure &&
      cancelClosure &&
      /self\.analyzer\.analyze\s*\(/.test(analyzeClosure) &&
      /self\.sendEvent\s*\(\s*"onProgress"\s*,/.test(analyzeClosure) &&
      /self\.jobRegistry\.cancel\s*\(/.test(cancelClosure) &&
      /self\.manifestStore\.removeTransientOutputs\s*\(/.test(cancelClosure)
  );
}

function hasTask4ScopeBoundary(sources) {
  const activeSource = Object.values(sources)
    .map((source) => stripSwiftComments(source ?? ""))
    .join("\n");
  const forbiddenPatterns = [
    /VNDetectHumanBodyPose3DRequest/i,
    /\bVision\s+3D\b/i,
    /\bMediaPipe\b/i,
    /\bcloud\b/i,
    /\bPython\b/i,
    /\bDocker\b/i,
    /\bface\s+recognition\b/i,
    /\bFormation\b/,
    /\bChoreoPose\b/,
    /\.dance\b/i,
    /\bURLSession\b/,
    /Double\s*\(\s*Int\.(?:min|max)\s*\)/,
  ];
  const obviousForceUnwrap = /(?:[A-Za-z0-9_\]\)])!(?!=)/;
  return !forbiddenPatterns.some((pattern) => pattern.test(activeSource)) &&
    !obviousForceUnwrap.test(maskSwiftStringLiterals(activeSource));
}

function stripTSComments(source) {
  let result = "";

  for (let index = 0; index < source.length; index += 1) {
    if (source.startsWith("//", index)) {
      while (index < source.length && source[index] !== "\n") {
        result += " ";
        index += 1;
      }
      result += source[index] ?? "";
      continue;
    }

    if (source.startsWith("/*", index)) {
      let depth = 1;
      result += "  ";
      index += 2;
      while (index < source.length && depth > 0) {
        if (source.startsWith("/*", index)) {
          depth += 1;
          result += "  ";
          index += 2;
        } else if (source.startsWith("*/", index)) {
          depth -= 1;
          result += "  ";
          index += 2;
        } else {
          result += source[index] === "\n" ? "\n" : " ";
          index += 1;
        }
      }
      index -= 1;
      continue;
    }

    if (source[index] === "'" || source[index] === '"' || source[index] === "`") {
      const quote = source[index];
      do {
        result += source[index];
        index += 1;
        if (source[index - 1] === "\\" && index < source.length) {
          result += source[index];
          index += 1;
        }
      } while (index < source.length && source[index] !== quote);
      if (index < source.length) {
        result += source[index];
      }
      continue;
    }

    result += source[index];
  }

  return result;
}

// ── Task 6: Crop Planner ──────────────────────────────────────

function hasTask6CropPlanner(focusCropPlanner) {
  if (!focusCropPlanner) return false;
  const source = stripSwiftComments(focusCropPlanner);
  const masked = maskSwiftStringLiterals(source);
  const planner = extractSwiftType(source, "FocusCropPlanner", "struct", masked);
  if (!planner) return false;

  const plan = extractSwiftFunction(planner, "plan", masked);
  const expandAndFit = extractSwiftFunction(planner, "expandAndFit");
  const smoothCrop = extractSwiftFunction(planner, "smoothCrop");
  if (!plan || !expandAndFit || !smoothCrop) return false;

  // All five exact constants
  const hasConstants =
    /static\s+let\s+headMargin\s*=\s*0\.20\b/.test(planner.source) &&
    /static\s+let\s+footMargin\s*=\s*0\.08\b/.test(planner.source) &&
    /static\s+let\s+sideMargin\s*=\s*0\.35\b/.test(planner.source) &&
    /static\s+let\s+maxCenterMovementPerSecond\s*=\s*0\.12\b/.test(planner.source) &&
    /static\s+let\s+maxScaleChangePerSecond\s*=\s*0\.18\b/.test(planner.source);
  if (!hasConstants) return false;

  // Pixel ratio multiplied by sourceHeight / sourceWidth (normalizedTargetRatio)
  const hasPixelRatioFormula =
    /pixelRatio\s*\*\s*sourceHeight\s*\/\s*sourceWidth\b/.test(planner.source);
  if (!hasPixelRatioFormula) return false;

  // Fixed-size x/y bound shifts (the dx/dy shift, not independent edge truncation)
  const hasFixedSizeShift = (functionSource) =>
    /x1\s*<\s*0\s*\?\s*-x1\s*:\s*\(x2\s*>\s*1\.0\s*\?\s*1\.0\s*-\s*x2\s*:\s*0\)/.test(functionSource) &&
    /y1\s*<\s*0\s*\?\s*-y1\s*:\s*\(y2\s*>\s*1\.0\s*\?\s*1\.0\s*-\s*y2\s*:\s*0\)/.test(functionSource);
  const hasBoundShift =
    hasFixedSizeShift(expandAndFit.source) &&
    hasFixedSizeShift(smoothCrop.source);
  if (!hasBoundShift) return false;

  // Malformed time/bbox/duplicate rejection
  const hasMalformedRejection =
    /FocusCropPlannerError\.invalidTimeMs\b/.test(plan.source) &&
    /FocusCropPlannerError\.invalidBBox\b/.test(plan.source) &&
    /FocusCropPlannerError\.duplicateOrOutOfOrderTime\b/.test(plan.source);
  if (!hasMalformedRejection) return false;

  // First-lost rejection
  const hasFirstLostRejection =
    /FocusCropPlannerError\.firstSampleLost\b/.test(plan.source);
  if (!hasFirstLostRejection) return false;

  // Lost crop copied exactly from prev.normalizedCrop
  const hasExactLostHold =
    /prev\.normalizedCrop\b/.test(plan.source) &&
    /Crop\s*\(\s*timeMs\s*:\s*sample\.timeMs\s*,\s*normalizedCrop\s*:\s*prev\.normalizedCrop\s*\)/.test(plan.source);
  if (!hasExactLostHold) return false;

  // No loss fallback: extract .lost branch body and verify expandAndFit is not called inside it
  const hasNoLossFallback = (() => {
    const lostIfMatch = /\.lost\s*\{/.exec(plan.source);
    if (!lostIfMatch) return false;
    const openIndex = lostIfMatch.index + lostIfMatch[0].length - 1;
    const bounds = extractBalancedBody(plan.source, openIndex);
    if (!bounds) return false;
    const lostBody = plan.source.slice(bounds.start, bounds.end);
    return !/expandAndFit\b/.test(lostBody) && !/\bCGRect\s*\(/.test(lostBody);
  })();
  if (!hasNoLossFallback) return false;

  return true;
}

// ── Task 6: Frame Compositor ──────────────────────────────────

function hasTask6FrameCompositor(focusFrameCompositor) {
  if (!focusFrameCompositor) return false;
  const source = stripSwiftComments(focusFrameCompositor);
  const masked = maskSwiftStringLiterals(source);
  const compositor = extractSwiftType(source, "FocusFrameCompositor", "class", masked);
  if (!compositor) return false;

  const render = extractSwiftFunction(compositor, "render", masked);
  if (!render) return false;

  // Positive output dimensions validation
  const hasOutputDimValidation =
    /input\.outputWidth\s*>\s*0[\s\S]*input\.outputHeight\s*>\s*0/.test(render.source) &&
    /malformedOutputDimensions\b/.test(render.source);
  if (!hasOutputDimValidation) return false;

  // Normalized crop validated before rendering
  const hasCropValidation =
    /validateNormalizedRect\s*\(\s*input\.normalizedCropRect/.test(render.source);
  if (!hasCropValidation) return false;

  // Every mask validated
  const hasEveryMaskValidation =
    /validateNormalizedRect\s*\(\s*mask\.normalizedRect/.test(render.source);
  if (!hasEveryMaskValidation) return false;

  // Top-left y = imageHeight * (1 - y - height) conversion
  const hasCoordinateConversion =
    /imageHeight\s*\*\s*\(\s*1\.0\s*-\s*normalized\.origin\.y\s*-\s*normalized\.height\s*\)/.test(compositor.source);
  if (!hasCoordinateConversion) return false;

  // Normalized minimum mask dimension in the required pixelation scale
  const hasPixelationScale =
    /max\s*\(\s*18\.0\s*,\s*normalizedMinDim\s*\*\s*imageLongEdge\s*\/\s*7\.0\s*\)/.test(render.source);
  if (!hasPixelationScale) return false;

  // CIPixellate per mask
  const hasPerMaskPixellate =
    /CIFilter\s*\(\s*name\s*:\s*"CIPixellate"\s*\)/.test(render.source) &&
    /pixellate\.setValue\s*\(/.test(render.source);
  if (!hasPerMaskPixellate) return false;

  // Cropped mask composited before final crop/scale (order: composited before crop)
  const renderBody = render.source;
  const composeIndex = renderBody.indexOf(".composited(over:");
  const cropIndex = renderBody.lastIndexOf(".cropped(to:");
  const hasCompositingBeforeCrop = composeIndex >= 0 && cropIndex > composeIndex;
  if (!hasCompositingBeforeCrop) return false;

  // Crop-origin translation before scale
  // The translation is a combined CGAffineTransform(translationX:... , y:...)
  const hasOriginTranslation =
    /translationX\s*:\s*-cropPixelRect\.origin\.x/.test(render.source) &&
    /\by\s*:\s*-cropPixelRect\.origin\.y/.test(render.source);
  if (!hasOriginTranslation) return false;

  // Malformed mask/crop/output errors
  const hasErrorCases =
    /malformedMaskRect\b/.test(render.source) &&
    /malformedCropRect\b/.test(render.source) &&
    /malformedOutputDimensions\b/.test(render.source);
  if (!hasErrorCases) return false;

  return true;
}

// ── Task 6: Preview Bridge ────────────────────────────────────

function hasSharedFramePrivacyGuard(focusFrameCompositor, focusRenderer, swiftModule) {
  const guardType = extractSwiftType(focusFrameCompositor, "FocusFramePrivacyGuard", "class");
  const masks = extractSwiftFunction(guardType, "masks");
  const expandedFaceRect = extractSwiftFunction(guardType, "expandedFaceRect");
  const isInsideTargetUpperRegion = extractSwiftFunction(guardType, "isInsideTargetUpperRegion");
  const rendererType = extractSwiftType(focusRenderer, "FocusRenderer", "class");
  const renderFrame = extractSwiftFunction(rendererType, "renderFrame");
  const moduleType = extractSwiftType(swiftModule, "ChoreoVideoFocusModule", "class");
  const definition = extractSwiftFunction(moduleType, "definition");
  if (!guardType || !masks || !expandedFaceRect || !isInsideTargetUpperRegion || !renderFrame || !definition) {
    return false;
  }

  const previewCall = findNamedCall(definition.source, definition.masked, "AsyncFunction", "renderPreviewFrame");
  const previewClosure = trailingClosure(definition.source, definition.masked, previewCall);
  if (!previewClosure) return false;

  return hasPatterns(masks.source, [
    /VNDetectFaceRectanglesRequest\s*\(\s*\)/,
    /try\s+handler\.perform\s*\(\s*\[\s*faceRequest\s*\]\s*\)/,
    /let\s+observations\s*=\s*faceRequest\.results\s*\?\?\s*\[\s*\]/,
    /guard\s+!historicalMasks\.isEmpty\s*\|\|\s*!observations\.isEmpty\s+else\s*\{\s*throw\s+FocusFramePrivacyGuardError\.insufficientEvidence/,
    /let\s+targetCandidateIndexes\s*=/,
    /let\s+unambiguousTargetFace\s*=\s*!mandatoryReviewOverlaps\s*&&\s*targetCandidateIndexes\.count\s*==\s*1/,
    /var\s+masks\s*=\s*historicalMasks\.map\s*\{[\s\S]*targetSafe:\s*false/,
    /for\s*\(index,\s*observation\)\s+in\s+observations\.enumerated\s*\(\s*\)/,
    /let\s+rect\s*=\s*expandedFaceRect\s*\(/,
    /let\s+targetSafe\s*=\s*unambiguousTargetFace\s*&&\s*targetCandidateIndexes\.contains\s*\(\s*index\s*\)/,
    /masks\.append\s*\(\s*\(\s*"frame-face-\\\(index\)"\s*,\s*rect\s*,\s*targetSafe:\s*targetSafe\s*\)\s*\)/,
    /return\s+masks/,
  ]) &&
    /\*\s*0\.30\b/.test(expandedFaceRect.source) &&
    /\*\s*0\.45\b/.test(isInsideTargetUpperRegion.source) &&
    /let\s+faceMaskRects\s*=\s*try\s+privacyGuard\.masks\s*\([\s\S]*historicalMasks:\s*existingMasks[\s\S]*mandatoryReviewOverlaps:\s*mandatoryReviewOverlaps/.test(renderFrame.source) &&
    /let\s+faceMaskInputs\s*=\s*try\s+self\.privacyGuard\.masks\s*\([\s\S]*historicalMasks:\s*historicalMasks[\s\S]*mandatoryReviewOverlaps:\s*mandatoryReviewOverlaps/.test(previewClosure) &&
    /let\s+historicalMasks\s*=\s*boundedFaceSamples\.filter\s*\{\s*!\$0\.targetAssociation\s*\}[\s\S]*targetSafe:\s*false/.test(previewClosure) &&
    /let\s+mandatoryReviewOverlaps\s*=\s*manifest\.reviewIntervals\.contains/.test(previewClosure) &&
    !/VNDetectFaceRectanglesRequest/.test(renderFrame.source) &&
    !/VNDetectFaceRectanglesRequest/.test(previewClosure) &&
    !/targetSafe:\s*fs\.targetAssociation/.test(previewClosure);
}

function hasTask6PreviewBridge(swiftModule) {
  if (!swiftModule) return false;
  const source = stripSwiftComments(swiftModule);
  const masked = maskSwiftStringLiterals(source);
  const moduleType = extractSwiftType(source, "ChoreoVideoFocusModule", "class", masked);
  if (!moduleType) return false;

  const definition = extractSwiftFunction(moduleType, "definition", masked);
  if (!definition) return false;

  // Find renderPreviewFrame AsyncFunction closure
  const previewCall = findNamedCall(definition.source, definition.masked, "AsyncFunction", "renderPreviewFrame");
  if (!previewCall) return false;

  let openIndex = previewCall.closeIndex + 1;
  while (/\s/.test(definition.masked[openIndex] ?? "")) openIndex += 1;
  if (definition.masked[openIndex] !== "{") return false;
  const closureBounds = extractBalancedBody(definition.masked, openIndex);
  if (!closureBounds) return false;
  const closureSource = definition.source.slice(closureBounds.start, closureBounds.end);
  const closureMasked = definition.masked.slice(closureBounds.start, closureBounds.end);

  // Job ID validation
  const hasJobIdValidation = /isValidJobId\s*\(\s*jobId\s*\)/.test(closureSource);
  if (!hasJobIdValidation) return false;

  // Canonical analysis path and manifest job validation
  const hasManifestValidation =
    /manifestStore\.manifestURL\s*\(\s*jobId\s*:\s*jobId\s*\)/.test(closureSource) &&
    /analysisURL\.standardizedFileURL\s*==\s*expectedAnalysisURL\.standardizedFileURL/.test(closureSource) &&
    /manifest\.jobId\s*==\s*jobId/.test(closureSource);
  if (!hasManifestValidation) return false;

  // Normalized manifest source validation
  const hasSourceIdentity =
    /let\s+normalizedSource\s*=\s*sourceURL\.resolvingSymlinksInPath\s*\(\s*\)\.standardizedFileURL/.test(closureSource) &&
    /return\s+u\.resolvingSymlinksInPath\s*\(\s*\)\.standardizedFileURL/.test(closureSource) &&
    /return\s+URL\s*\(\s*fileURLWithPath\s*:\s*manifest\.sourceUri\s*\)\.resolvingSymlinksInPath\s*\(\s*\)\.standardizedFileURL/.test(closureSource) &&
    /guard\s+normalizedSource\s*==\s*manifestSourceURL\s+else/.test(closureSource);
  if (!hasSourceIdentity) return false;

  // Finite, nonnegative, at-most-600 checks must share the decoded-time guard.
  const actualTimeDeclaration =
    /\blet\s+actualTimeSeconds\s*=\s*CMTimeGetSeconds\s*\(\s*actualTime\s*\)/.exec(closureMasked);
  const actualTimeConversion = actualTimeDeclaration
    ? /\blet\s+actualTimeMs\b/.exec(closureMasked.slice(actualTimeDeclaration.index + actualTimeDeclaration[0].length))
    : null;
  const actualTimeGuardWindow = actualTimeDeclaration && actualTimeConversion
    ? closureMasked.slice(
        actualTimeDeclaration.index + actualTimeDeclaration[0].length,
        actualTimeDeclaration.index + actualTimeDeclaration[0].length + actualTimeConversion.index,
      )
    : "";
  const actualTimeGuards = [
    ...maskNestedSwiftBlocks(actualTimeGuardWindow).matchAll(/\bguard\b([\s\S]*?)\belse\b/g),
  ];
  const hasActualTimeValidation = actualTimeGuards.some((guardMatch) =>
    /actualTimeSeconds\.isFinite/.test(guardMatch[1]) &&
    /actualTimeSeconds\s*>=\s*0\.0/.test(guardMatch[1]) &&
    /actualTimeSeconds\s*<=\s*600\.0/.test(guardMatch[1])
  );
  if (!hasActualTimeValidation) return false;

  // .toNearestOrAwayFromZero rounding
  const hasDeterministicRounding =
    /rounded\s*\(\s*\.toNearestOrAwayFromZero\s*\)/.test(closureSource);
  if (!hasDeterministicRounding) return false;

  // Returned "timeMs": actualTimeMs
  const hasActualTimeMsReturn =
    /"timeMs"\s*:\s*actualTimeMs\b/.test(closureSource);
  if (!hasActualTimeMsReturn) return false;

  // Exact/nearest face sample selection
  const hasFaceSampleSelection =
    /faceSampleTimes\b/.test(closureSource) &&
    /nearestTime\b/.test(closureSource) &&
    /manifest\.faceSamples/.test(closureSource);
  if (!hasFaceSampleSelection) return false;

  // Explicit mask-distance calculation and comparison
  const hasMaskDistance =
    /maxMaskDistanceMs\b/.test(closureSource) &&
    /abs\s*\(\s*actualTimeMs\s*-\s*nearestTime\s*\)/.test(closureSource);
  if (!hasMaskDistance) return false;

  // Missing or stale history must fall through to the shared per-frame Vision guard.
  const hasPerFramePrivacyFallback =
    /let\s+boundedFaceSamples\s*:\s*\[FocusFaceMaskSample\]/.test(closureSource) &&
    /if\s+let\s+nearestTime[\s\S]*abs\s*\(\s*actualTimeMs\s*-\s*nearestTime\s*\)\s*<=\s*maxMaskDistanceMs/.test(closureSource) &&
    /else\s*\{\s*boundedFaceSamples\s*=\s*\[\s*\]\s*\}/.test(closureSource) &&
    /privacyGuard\.masks\s*\(/.test(closureSource) &&
    !/guard\s+!nearestFaceSamples\.isEmpty/.test(closureSource);
  const hasLegacyHistoricalFailClosed =
    /guard\s+!nearestFaceSamples\.isEmpty\s+else\s*\{\s*throw\s+FocusAnalyzerError\.invalidRequest\s*\}/.test(closureSource) &&
    /guard\s+abs\s*\(\s*actualTimeMs\s*-\s*nearestTime\s*\)\s*<=\s*maxMaskDistanceMs\s+else\s*\{\s*throw\s+FocusAnalyzerError\.invalidRequest\s*\}/.test(closureSource);
  if (!hasPerFramePrivacyFallback && !hasLegacyHistoricalFailClosed) return false;

  // Preview dimensions derived in pixel space with long edge 720
  const has720Limit =
    /maxLongEdge\s*=\s*720\b/.test(closureSource) &&
    /pixelCropW\s*=\s*crop\.normalizedCrop\.width\s*\*\s*sourceWidth/.test(closureSource) &&
    /pixelCropH\s*=\s*crop\.normalizedCrop\.height\s*\*\s*sourceHeight/.test(closureSource);
  if (!has720Limit) return false;

  // replaceItemAt for existing output and no remove-then-move gap
  const hasAtomicReplacement =
    /replaceItemAt\s*\(\s*previewURL/.test(closureSource) &&
    /\.tmp\b/.test(closureSource) &&
    !/removeItem\s*\(\s*at\s*:\s*previewURL\s*\)/.test(closureSource);
  if (!hasAtomicReplacement) return false;

  // Required Apple imports and no force unwrap
  const hasRequiredImports =
    /import\s+AVFoundation\b/.test(source) &&
    /import\s+CoreGraphics\b/.test(source) &&
    /import\s+CoreImage\b/.test(source) &&
    /import\s+ExpoModulesCore\b/.test(source) &&
    /import\s+Foundation\b/.test(source) &&
    /import\s+ImageIO\b/.test(source);
  if (!hasRequiredImports) return false;

  const hasNoForceUnwrap = !/(?:[A-Za-z0-9_\]\)])!(?!=)/.test(maskSwiftStringLiterals(source));
  if (!hasNoForceUnwrap) return false;

  // Native preview exposure
  if (!/AsyncFunction\s*\(\s*"renderPreviewFrame"\s*\)/.test(definition.source)) return false;

  return true;
}

// ── Task 6: Preview Wrapper ───────────────────────────────────

function hasTask6PreviewWrapper(wrapperSource) {
  if (!wrapperSource) return false;
  const source = stripTSComments(wrapperSource);
  const extractFunction = (name) => {
    const match = new RegExp(`\\b(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\b[^\\{]*\\{`).exec(source);
    if (!match) return null;
    const openIndex = match.index + match[0].lastIndexOf("{");
    const bounds = extractBalancedBody(source, openIndex);
    return bounds ? source.slice(bounds.start, bounds.end) : null;
  };
  const renderPreviewFrame = extractFunction("renderPreviewFrame");
  const validatePreviewRequest = extractFunction("validatePreviewRequest");
  const normalizePreviewResult = extractFunction("normalizePreviewResult");
  if (!renderPreviewFrame || !validatePreviewRequest || !normalizePreviewResult) return false;

  // Exact job ID regex
  const hasJobIdRegex = /JOB_ID_PATTERN\s*=\s*\/\^\[A-Za-z0-9_\-\]\+\$\/\s*/.test(source);
  const hasJobIdValidation =
    /!JOB_ID_PATTERN\.test\s*\(\s*request\.jobId\s*\)/.test(validatePreviewRequest);
  if (!hasJobIdRegex || !hasJobIdValidation) return false;

  // Request validation before native loading/call (validatePreviewRequest called before loadChoreoVideoFocus)
  const hasPreCallValidation =
    renderPreviewFrame.indexOf("validatePreviewRequest(request)") >= 0 &&
    renderPreviewFrame.indexOf("validatePreviewRequest(request)") <
      renderPreviewFrame.indexOf("loadChoreoVideoFocus()");
  if (!hasPreCallValidation) return false;

  // Local source and file analysis URI validation
  const hasSourceValidation =
    /request\.uri\.includes\s*\(\s*":\/\/"\s*\)[\s\S]*!request\.uri\.startsWith\s*\(\s*"file:\/\/"\s*\)/.test(validatePreviewRequest) &&
    /!request\.analysisUri\.startsWith\s*\(\s*"file:\/\/"\s*\)/.test(validatePreviewRequest);
  if (!hasSourceValidation) return false;

  // Finite, domain timestamp, and aspect validation
  const hasTimeValidation =
    /Number\.isFinite\s*\(\s*request\.timeMs\s*\)/.test(validatePreviewRequest) &&
    /request\.timeMs\s*<\s*0\b/.test(validatePreviewRequest) &&
    /request\.timeMs\s*>\s*600_000\b/.test(validatePreviewRequest) &&
    /!VALID_ASPECT_RATIOS\.has\s*\(\s*request\.aspectRatio\s*\)/.test(validatePreviewRequest);
  if (!hasTimeValidation) return false;

  // Local result URI validation
  const hasResultUriValidation =
    /uri\.includes\s*\(\s*":\/\/"\s*\)[\s\S]*!uri\.startsWith\s*\(\s*"file:\/\/"\s*\)/.test(normalizePreviewResult);
  if (!hasResultUriValidation) return false;

  // Positive integer dimensions
  const hasDimValidation =
    /width\s*<=\s*0\s*\|\|\s*!Number\.isInteger\s*\(\s*width\s*\)/.test(normalizePreviewResult) &&
    /height\s*<=\s*0\s*\|\|\s*!Number\.isInteger\s*\(\s*height\s*\)/.test(normalizePreviewResult);
  if (!hasDimValidation) return false;

  // Finite, domain result time (for preview result)
  const hasResultTimeValidation =
    /const\s+timeMs\s*=\s*requiredFiniteNumber\s*\(\s*result\.timeMs\s*,\s*"preview\.timeMs"\s*\)/.test(normalizePreviewResult) &&
    /timeMs\s*<\s*0\s*\|\|\s*timeMs\s*>\s*600_000\b/.test(normalizePreviewResult);
  if (!hasResultTimeValidation) return false;

  // Native renderPreviewFrame exposure
  const hasRenderExposure =
    /export\s+async\s+function\s+renderPreviewFrame\s*\(\s*request\s*:\s*FocusPreviewRequest\s*,?\s*\)/.test(source) &&
    /mod\.renderPreviewFrame\s*\(\s*request\s*\)/.test(renderPreviewFrame);
  if (!hasRenderExposure) return false;

  return true;
}

function stripPodspecComments(source) {
  let result = "";
  let quote = null;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      result += character;
      if (character === "\\" && index + 1 < source.length) {
        result += source[index + 1];
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      result += character;
      continue;
    }

    if (character === "#") {
      while (index < source.length && source[index] !== "\n") {
        result += " ";
        index += 1;
      }
      result += source[index] ?? "";
      continue;
    }

    result += character;
  }

  return result;
}

function getPodspecDependencies(podspec) {
  return [...stripPodspecComments(podspec).matchAll(/^\s*s\.dependency\s+['"]([^'"]+)['"]/gm)].map(
    (match) => match[1],
  );
}

function hasWrapperOperation(wrapperSource, operationName) {
  const asyncExport = `export async function ${operationName}`;
  const syncExport = `export function ${operationName}`;
  return wrapperSource.includes(asyncExport) || wrapperSource.includes(syncExport);
}

function hasTask7NativeExport(focusRenderer, focusManifestStore, focusJobRegistry, swiftModule, focusFrameCompositor) {
  const rendererCode = canonicalizeTask7SwiftSource(focusRenderer);
  const manifestStoreCode = canonicalizeTask7SwiftSource(focusManifestStore);
  const compositorCode = canonicalizeTask7SwiftSource(focusFrameCompositor);
  return (
    evaluateTask7NativeExport(focusRenderer, focusManifestStore, focusJobRegistry, swiftModule, focusFrameCompositor)
      .every((check) => check.ok) &&
    /rounded\(\.down\)/.test(rendererCode) &&
    /func\s+validateOwnedURL/.test(manifestStoreCode) &&
    compositorCode.includes(task7SwiftStringToken("CIPixellate")) &&
    manifestStoreCode.includes(task7SwiftStringToken("\\(jobId).partial.mp4"))
  );
}

function evaluateTask7NativeExport(focusRenderer, focusManifestStore, focusJobRegistry, swiftModule, focusFrameCompositor) {
  const rendererCode = canonicalizeTask7SwiftSource(focusRenderer);
  const storeCode = canonicalizeTask7SwiftSource(focusManifestStore);
  const registryCode = canonicalizeTask7SwiftSource(focusJobRegistry);
  const moduleCode = canonicalizeTask7SwiftSource(swiftModule);
  const privacyGuardCode = canonicalizeTask7SwiftSource(focusFrameCompositor);
  const requestType = extractSwiftType(rendererCode, "FocusExportRequest", "struct");
  const requestInitializer = extractSwiftInitializer(requestType);
  const requestInitSource = requestInitializer?.source ?? "";
  const rendererType = extractSwiftType(rendererCode, "FocusRenderer", "class");
  const exportOwned = extractSwiftFunction(rendererType, "exportOwned");
  const exportOwnedSource = exportOwned?.source ?? "";
  const makeVideoComposition = extractSwiftFunction(rendererType, "makeVideoComposition");
  const makeVideoCompositionSource = makeVideoComposition?.source ?? "";
  const renderFrame = extractSwiftFunction(rendererType, "renderFrame");
  const renderFrameSource = renderFrame?.source ?? "";
  const privacyGuardType = extractSwiftType(privacyGuardCode, "FocusFramePrivacyGuard", "class");
  const faceSafetyMasks = extractSwiftFunction(privacyGuardType, "masks");
  const faceSafetyMasksSource = faceSafetyMasks?.source ?? "";
  const isInsideTargetUpperRegion = extractSwiftFunction(privacyGuardType, "isInsideTargetUpperRegion");
  const isInsideTargetUpperRegionSource = isInsideTargetUpperRegion?.source ?? "";
  const validatedManifest = extractSwiftFunction(rendererType, "validatedManifest");
  const validatedManifestSource = validatedManifest?.source ?? "";
  const outputSize = extractSwiftFunction(rendererType, "outputSize");
  const outputSizeSource = outputSize?.source ?? "";
  const timelineType = extractSwiftType(rendererCode, "FocusRenderTimeline", "struct");
  const nonTargetFaceMasks = extractSwiftFunction(timelineType, "nonTargetFaceMasks");
  const nonTargetFaceMasksSource = nonTargetFaceMasks?.source ?? "";
  const interpolatedCrop = extractSwiftFunction(timelineType, "interpolatedCrop");
  const interpolatedCropSource = interpolatedCrop?.source ?? "";
  const storeType = extractSwiftType(storeCode, "FocusManifestStore", "class");
  const partialExportURL = extractSwiftFunction(storeType, "partialExportURL");
  const partialExportURLSource = partialExportURL?.source ?? "";
  const validateOwnedURL = extractSwiftFunction(storeType, "validateOwnedURL");
  const validateOwnedURLSource = validateOwnedURL?.source ?? "";
  const deletePendingJobArtifacts = extractSwiftFunction(storeType, "deletePendingJobArtifacts");
  const deletePendingJobArtifactsSource = deletePendingJobArtifacts?.source ?? "";
  const moduleType = extractSwiftType(moduleCode, "ChoreoVideoFocusModule", "class");
  const definition = extractSwiftFunction(moduleType, "definition");
  const definitionSource = definition?.source ?? "";
  const partialValidation = exportOwnedSource.indexOf("let partialURL = try manifestStore.validateOwnedURL");
  const finalValidation = exportOwnedSource.indexOf("let finalURL = try manifestStore.validateOwnedURL");
  const firstExportFileOperation = exportOwnedSource.search(/fileManager\.(?:createDirectory|removeItem|replaceItemAt|moveItem)/);
  const cropPlannerCalls = rendererCode.match(/FocusCropPlanner\.plan\s*\(/g) ?? [];
  const plannedCrops = exportOwnedSource.indexOf("let plannedCrops = try FocusCropPlanner.plan");
  const videoLoop = exportOwnedSource.indexOf("while nextVideoSample");
  const positiveEvenGuards = outputSizeSource.match(
    /guard\s+width\s*>\s*0,\s*height\s*>\s*0,\s*width\s*%\s*2\s*==\s*0,\s*height\s*%\s*2\s*==\s*0\s+else/g,
  ) ?? [];
  const checks = {
    "task7-request-guards": new RegExp(
      `isValidJobId[\\s\\S]*aspectRatio\\s*==\\s*${task7SwiftStringPattern("source")}` +
      `[\\s\\S]*aspectRatio\\s*==\\s*${task7SwiftStringPattern("9:16")}` +
      `[\\s\\S]*maxLongEdge\\s*==\\s*2560` +
      `[\\s\\S]*anonymization\\s*==\\s*${task7SwiftStringPattern("mosaic")}` +
      `[\\s\\S]*preserveAudio\\s*==\\s*true`,
    ).test(requestInitSource),
    "task7-output-sizing": /let\s+portraitUnit\s*=\s*maximumUnit\s*-\s*maximumUnit\s*%\s*2/.test(outputSizeSource) && /width\s*=\s*portraitUnit\s*\*\s*9/.test(outputSizeSource) && /height\s*=\s*portraitUnit\s*\*\s*16/.test(outputSizeSource) && /FocusCropPlanner\.plan\([\s\S]*aspectRatio:\s*request\.aspectRatio/.test(exportOwnedSource),
    "task7-media-integrity": /let\s+actualWidth\s*=/.test(rendererCode) && /let\s+actualHeight\s*=/.test(rendererCode) && /durationMs\s*==\s*manifest\.durationMs/.test(rendererCode) && /actualWidth\s*==\s*manifest\.sourceWidth/.test(rendererCode) && /actualHeight\s*==\s*manifest\.sourceHeight/.test(rendererCode) && /max\(actualWidth,\s*actualHeight\)\s*<=\s*4096/.test(rendererCode) && /guard\s+normalizedRequest\s*==\s*normalizedManifest\s+else/.test(rendererCode),
    "task7-video-pipeline": /AVAssetReaderVideoCompositionOutput/.test(exportOwnedSource) && /AVAssetWriterInputPixelBufferAdaptor/.test(exportOwnedSource) && /AVVideoCodecType\.h264/.test(exportOwnedSource) && /CMSampleBufferGetPresentationTimeStamp\(sampleBuffer\)/.test(exportOwnedSource) && /withPresentationTime:\s*timestamp/.test(exportOwnedSource),
    "task7-audio-coordination": /AVAssetReaderTrackOutput/.test(rendererCode) && /audioWriterInput\.append\(audioSampleBuffer\)/.test(rendererCode) && /nextVideoSample/.test(rendererCode) && /nextAudioSample/.test(rendererCode),
    "task7-nonblocking-media-pump": /if\s+let\s+sampleBuffer\s*=\s*nextVideoSample,\s*videoWriterInput\.isReadyForMoreMediaData/.test(exportOwnedSource) && /if\s+let\s+audioSampleBuffer\s*=\s*nextAudioSample,\s*let\s+audioWriterInput,\s*audioWriterInput\.isReadyForMoreMediaData/.test(exportOwnedSource) && /var\s+madeProgress\s*=\s*false/.test(exportOwnedSource) && /if\s+!madeProgress\s*\{[\s\S]*Thread\.sleep/.test(exportOwnedSource) && !/func\s+waitUntilReady\s*\(/.test(rendererCode),
    "task7-frame-privacy": /let\s+rendered\s*=\s*try\s+renderFrame/.test(exportOwnedSource) && /return\s+try\s+compositor\.render/.test(renderFrameSource) && /let\s+faceMaskRects\s*=\s*try\s+privacyGuard\.masks/.test(renderFrameSource) && /VNDetectFaceRectanglesRequest/.test(faceSafetyMasksSource) && /isInsideTargetUpperRegion\(rect,\s*target:\s*target\)/.test(faceSafetyMasksSource) && /maximumDetectionDimension\s*=\s*720/.test(privacyGuardCode) && /\*\s*0\.45/.test(isInsideTargetUpperRegionSource),
    "task7-cancellation": /jobRegistry\.withJobIOLock\(jobId:\s*request\.jobId\)/.test(rendererCode) && /while\s+nextVideoSample\s*!=\s*nil\s*\|\|\s*nextAudioSample\s*!=\s*nil\s*\{[\s\S]*jobRegistry\.isCancelled[\s\S]*reader\.status[\s\S]*writer\.status/.test(exportOwnedSource) && /guard\s+!jobRegistry\.isCancelled\(jobId:\s*request\.jobId\)\s+else[\s\S]*audioWriterInput\.append/.test(exportOwnedSource) && /removeItem\(at:\s*partialURL\)/.test(rendererCode),
    "task7-finalization": /finishWriting/.test(rendererCode) && /writer\.status\s*==\s*\.completed/.test(rendererCode) && /replaceItemAt\(finalURL,\s*withItemAt:\s*partialURL\)/.test(rendererCode) && /moveItem\(at:\s*partialURL,\s*to:\s*finalURL\)/.test(rendererCode),
    "task7-cancellable-finalization": /finishSemaphore\.wait\(timeout:/.test(exportOwnedSource) && /writer\.cancelWriting\(\)/.test(exportOwnedSource) && /jobRegistry\.isCancelled\(jobId:\s*request\.jobId\)/.test(exportOwnedSource) && !/finishSemaphore\.wait\(\)/.test(exportOwnedSource),
    "task7-owned-deletion": /resolvedJobDirectory/.test(storeCode) && /resolvedFinalURL/.test(storeCode) && /guard\s+isContained\(resolvedJobDirectory,\s*in:\s*resolvedRoot\)\s+else/.test(storeCode) && /guard\s+isContained\(resolvedFinalURL,\s*in:\s*resolvedRoot\)\s+else/.test(storeCode) && /guard\s+validatedOutput\s*==\s*finalURL\s+else/.test(storeCode) && /withJobIOLock/.test(registryCode),
    "task7-pending-deletion": /if\s+try\s+loadCheckpoint\(jobId:\s*jobId\)\s*!=\s*nil\s*\{[\s\S]*deleteJobArtifacts\(jobId:\s*jobId,\s*outputURL:\s*nil\)/.test(deletePendingJobArtifactsSource) && /guard\s+isContained\(jobDirectoryURL,\s*in:\s*resolvedRoot\),\s*isContained\(finalURL,\s*in:\s*resolvedRoot\)\s+else/.test(deletePendingJobArtifactsSource) && /if\s+analysisURL\s*!=\s*nil\s*\{[\s\S]*deleteJobArtifacts[\s\S]*else\s*\{[\s\S]*outputURL\s*==\s*nil[\s\S]*deletePendingJobArtifacts/.test(rendererCode),
    "task7-export-bridge": new RegExp(`AsyncFunction\\s*\\(\\s*${task7SwiftStringPattern("exportVideo")}\\s*\\)[\\s\\S]*self\\.renderer\\.export`).test(definitionSource) && new RegExp(`AsyncFunction\\s*\\(\\s*${task7SwiftStringPattern("deleteJob")}\\s*\\)[\\s\\S]*self\\.renderer\\.deleteJob`).test(definitionSource),
    "task7-output-no-upscale": /let\s+scale\s*=\s*min\(1\.0,\s*Double\(maxLongEdge\)\s*\/\s*Double\(sourceLongEdge\)\)/.test(rendererCode) && /maximumUnit\s*=\s*min\(sourceWidth\s*\/\s*9,\s*sourceHeight\s*\/\s*16/.test(rendererCode),
    "task7-audio-pts-order": /nextVideoSample/.test(exportOwnedSource) && /nextAudioSample/.test(exportOwnedSource) && /videoWriterInput\.isReadyForMoreMediaData/.test(exportOwnedSource) && /audioWriterInput\.isReadyForMoreMediaData/.test(exportOwnedSource) && /audioWriterInput\.append\(audioSampleBuffer\)/.test(exportOwnedSource),
    "task7-media-progress": /let\s+processedMs\s*=\s*min\(timestampMs,\s*durationMs\)/.test(rendererCode) && /processedMs\s*-\s*lastProgressMs\s*>=\s*250/.test(rendererCode),
    "task7-wait-terminal-states": /reader\.status\s*!=\s*\.failed,\s*reader\.status\s*!=\s*\.cancelled/.test(rendererCode) && /writer\.status\s*!=\s*\.failed,\s*writer\.status\s*!=\s*\.cancelled/.test(rendererCode),
    "task7-partial-defer": /defer\s*\{\s*if\s*!completed,\s*fileManager\.fileExists\(atPath:\s*partialURL\.path\)\s*\{\s*try\?\s*fileManager\.removeItem\(at:\s*partialURL\)/.test(rendererCode),
    "task7-manifest-media-match": /durationMs\s*==\s*manifest\.durationMs/.test(rendererCode) && /actualWidth\s*==\s*manifest\.sourceWidth/.test(rendererCode) && /actualHeight\s*==\s*manifest\.sourceHeight/.test(rendererCode),
    "task7-delete-manifest-source": /guard\s+let\s+manifest\s*=\s*try\s+loadCheckpoint\(jobId:\s*jobId\)\s+else/.test(storeCode) && /guard\s+let\s+sourceURL/.test(storeCode) && /!isContained\(sourceURL,\s*in:\s*jobDirectoryURL\),\s*sourceURL\s*!=\s*finalURL/.test(storeCode),
    "task7-final-replace": /if\s+fileManager\.fileExists\(atPath:\s*finalURL\.path\)\s*\{\s*_\s*=\s*try\s+fileManager\.replaceItemAt\(finalURL,\s*withItemAt:\s*partialURL\)/.test(rendererCode),
    "task7-target-face-uniqueness": /let\s+targetCandidateIndexes\s*=/.test(privacyGuardCode) && /let\s+unambiguousTargetFace\s*=\s*!mandatoryReviewOverlaps\s*&&\s*targetCandidateIndexes\.count\s*==\s*1/.test(privacyGuardCode) && /targetCandidateIndexes\.contains\(index\)/.test(privacyGuardCode) && /upperTargetBoundary/.test(privacyGuardCode) && /\*\s*0\.45/.test(privacyGuardCode),
    "task7-target-mask-provenance": /var\s+masks\s*=\s*historicalMasks\.map\s*\{[\s\S]*targetSafe:\s*false/.test(faceSafetyMasksSource) && new RegExp("masks\\.append\\(\\(" + task7SwiftStringPattern("frame-face-\\(index)") + ",\\s*rect,\\s*targetSafe:\\s*targetSafe\\)\\)").test(faceSafetyMasksSource) && !/masks\s*\[[^\]]+\]\s*=/.test(faceSafetyMasksSource) && !/masks\.(?:remove|removeAll|replaceSubrange)\s*\(/.test(faceSafetyMasksSource) && /return\s+masks/.test(faceSafetyMasksSource),
    "task7-result-dimension-types": /return\s+FocusExportResult\([\s\S]*width:\s*Int\(outputSize\.width\),\s*height:\s*Int\(outputSize\.height\)/.test(exportOwnedSource),
    "task7-export-path-ownership": partialValidation >= 0 && finalValidation > partialValidation && firstExportFileOperation > finalValidation && /let\s+partialCandidateURL\s*=\s*try\s+manifestStore\.partialExportURL/.test(exportOwnedSource) && /let\s+finalCandidateURL\s*=\s*try\s+manifestStore\.finalExportURL/.test(exportOwnedSource) && /let\s+resolvedSourceURL\s*=\s*sourceURL\.resolvingSymlinksInPath\(\)\.standardizedFileURL/.test(exportOwnedSource) && new RegExp(`partialURL\\.lastPathComponent\\s*==\\s*${task7SwiftStringPattern("\\(request.jobId).partial.mp4")}`).test(exportOwnedSource) && new RegExp(`finalURL\\.lastPathComponent\\s*==\\s*${task7SwiftStringPattern("\\(request.jobId).mp4")}`).test(exportOwnedSource) && /partialURL\s*!=\s*resolvedSourceURL,\s*finalURL\s*!=\s*resolvedSourceURL/.test(exportOwnedSource) && partialExportURLSource.includes(task7SwiftStringToken("\\(jobId).partial.mp4")) && /guard\s+isContained\(resolvedJobDirectory,\s*in:\s*resolvedRoot\)\s+else/.test(validateOwnedURLSource) && /guard\s+isContained\(resolvedFinalURL,\s*in:\s*resolvedRoot\)\s+else/.test(validateOwnedURLSource),
    "task7-source-frame-timing": /composition\.sourceTrackIDForFrameTiming\s*=\s*track\.trackID/.test(makeVideoCompositionSource) && /let\s+minimumFrameDuration\s*=\s*track\.minFrameDuration/.test(makeVideoCompositionSource) && !/nominalFrameRate\s*\.rounded/.test(makeVideoCompositionSource) && !/CMTime\(\s*value:\s*1,\s*timescale:\s*1\s*\)/.test(makeVideoCompositionSource),
    "task7-historical-mask-timeline": /let\s+faceGroups\s*:/.test(timelineType?.source ?? "") && /nearestFaceGroup\(at:\s*timestampMs\)/.test(nonTargetFaceMasksSource) && /abs\(timestampMs\s*-\s*group\.timeMs\)\s*<=\s*maxFaceSampleDistanceMs/.test(nonTargetFaceMasksSource) && /\.filter\s*\{\s*!\$0\.targetAssociation\s*\}/.test(nonTargetFaceMasksSource) && /targetSafe:\s*false/.test(nonTargetFaceMasksSource) && /timeline\.nonTargetFaceMasks\(at:\s*timestampMs\)/.test(renderFrameSource),
    "task7-render-timeline": cropPlannerCalls.length === 1 && plannedCrops >= 0 && videoLoop > plannedCrops && /let\s+timeline\s*=\s*try\s+FocusRenderTimeline/.test(exportOwnedSource) && /timeline\.targetSample\(at:\s*timestampMs\)/.test(renderFrameSource) && /timeline\.interpolatedCrop\(at:\s*timestampMs\)/.test(renderFrameSource) && !/FocusCropPlanner\.plan|\.filter\s*\{|\.sorted\s*\{/.test(renderFrameSource) && /if\s+targetSamples\[lowerIndex\]\.state\s*==\s*\.lost\s*\{[\s\S]*return\s+lowerCrop\.normalizedCrop/.test(interpolatedCropSource) && /interpolationRatio/.test(interpolatedCropSource),
    "task7-unresolved-review-guard": /guard\s+!manifest\.reviewIntervals\.contains\s*\{\s*!\$0\.resolved\s*&&\s*\$0\.mandatory\s*\}\s+else/.test(validatedManifestSource),
    "task7-manifest-job-guard": /guard\s+manifest\.jobId\s*==\s*request\.jobId\s+else/.test(validatedManifestSource),
    "task7-analysis-uri-guard": /analysisURL\.resolvingSymlinksInPath\(\)\.standardizedFileURL\s*==\s*expectedURL\.resolvingSymlinksInPath\(\)\.standardizedFileURL/.test(validatedManifestSource),
    "task7-positive-even-output": positiveEvenGuards.length >= 2,
    "task7-preferred-transform-scope": /layerInstruction\.setTransform\(track\.preferredTransform,\s*at:\s*\.zero\)/.test(makeVideoCompositionSource),
  };
  return Object.entries(checks).map(([id, ok]) => ({ id, ok }));
}

function getMissingWrapperOperations(wrapperSource) {
  const required = [
    "getCapabilities",
    "analyzeVideo",
    "applyTargetCorrection",
    "cancelJob",
    "onProgress",
    "renderPreviewFrame",
  ];
  return required.filter((name) => !hasWrapperOperation(wrapperSource, name));
}

function getMissingWrapperOperationsForMutation(wrapperSource) {
  const required = [
    "getCapabilities",
    "analyzeVideo",
    "applyTargetCorrection",
    "cancelJob",
    "onProgress",
    "renderPreviewFrame",
  ];
  return required.filter((name) => !hasWrapperOperation(wrapperSource, name));
}

export function evaluateVideoFocusNativeReadiness({
  packageJson,
  modulePackageJson,
  moduleConfig,
  swiftModule,
  focusModels = "",
  focusVisionDetector = "",
  focusManifestStore = "",
  focusJobRegistry = "",
  focusAnalyzer = "",
  focusCropPlanner = "",
  focusFrameCompositor = "",
  focusRenderer = "",
  podspec,
  moduleIndex,
  wrapperSource = "",
}) {
  const checks = [];
  const iosModules = moduleConfig?.ios?.modules;
  const extraIosModules = Array.isArray(iosModules)
    ? iosModules.filter((moduleName) => moduleName !== "ChoreoVideoFocusModule")
    : [];
  const podspecDependencies = getPodspecDependencies(podspec);
  const extraPodspecDependencies = podspecDependencies.filter(
    (dependency) => dependency !== "ExpoModulesCore",
  );

  checks.push(
    packageJson?.scripts?.["check:video-focus-native"] === "node scripts/check-video-focus-native.mjs" &&
      packageJson?.scripts?.["test:video-focus-native-check"] === "node tests/checkVideoFocusNative.test.mjs"
      ? pass("npm-scripts", "npm scripts", "Video focus readiness commands are wired to their local scripts.")
      : fail(
          "npm-scripts",
          "npm scripts",
          "The video focus readiness npm scripts are missing or point to another command.",
          "Add the requested check:video-focus-native and test:video-focus-native-check scripts to package.json.",
        ),
  );

  checks.push(
    moduleConfig?.platforms?.length === 1 &&
      moduleConfig.platforms[0] === "ios" &&
      Array.isArray(iosModules) &&
      iosModules.length === 1 &&
      iosModules[0] === "ChoreoVideoFocusModule"
      ? pass("expo-module-config", "Expo iOS module config", "ChoreoVideoFocusModule is the only exposed platform module.")
      : fail(
          "expo-module-config",
          "Expo iOS module config",
          extraIosModules.length > 0
            ? `expo-module.config.json declares unexpected iOS module(s): ${extraIosModules.join(", ")}.`
            : "expo-module.config.json must expose exactly ChoreoVideoFocusModule for iOS.",
          extraIosModules.length > 0
            ? `Remove the extra iOS module declaration(s): ${extraIosModules.join(", ")}.`
            : 'Set `platforms` to `["ios"]` and `ios.modules` to `["ChoreoVideoFocusModule"]`.',
        ),
  );

  checks.push(
    hasScopedSwiftCapabilities(swiftModule)
      ? pass("swift-module", "Swift capability module", "ChoreoVideoFocus exposes the required on-device iOS capabilities.")
      : fail(
          "swift-module",
          "Swift capability module",
          "ChoreoVideoFocusModule.swift is missing getCapabilities or a required capability value.",
          "Define ChoreoVideoFocus.getCapabilities with every capability value from task-3-brief.md.",
        ),
  );

  checks.push(
    hasFocusModels(focusModels)
      ? pass("focus-models", "native analysis models", "Codable analysis and versioned manifest models use normalized top-left boxes.")
      : fail("focus-models", "native analysis models", "FocusModels.swift is missing a required Codable Task 4 model.", "Define every Task 4 model and the versioned FocusManifest in FocusModels.swift."),
  );

  checks.push(
    hasVisionDetector(focusVisionDetector)
      ? pass("vision-detector", "Apple Vision 2D detector", "Body pose and all qualifying face observations share one oriented-image detector boundary.")
      : fail("vision-detector", "Apple Vision 2D detector", "The detector is missing a required body, face, confidence, joint-count, or top-left conversion primitive.", "Use the two Task 4 Vision requests on one CGImage and convert boxes once at the detector boundary."),
  );

  checks.push(
    hasAnalysisGenerator(focusAnalyzer)
      ? pass("analysis-generator", "oriented 720p frame generator", "AVAssetImageGenerator applies orientation, 1280x720 maximum size, and 20ms tolerances.")
      : fail("analysis-generator", "oriented 720p frame generator", "FocusAnalyzer is missing the required AVAssetImageGenerator configuration.", "Configure preferred transform, 1280x720 maximumSize, and both 0.02 second tolerances."),
  );

  checks.push(
    hasAnalysisSelection(focusModels, focusAnalyzer)
      ? pass("analysis-selection", "selection, sampling, and actual progress", "The analyzer clamps FPS, selects the tapped body, samples both directions, and reports processed-frame progress.")
      : fail("analysis-selection", "selection, sampling, and actual progress", "Request clamping, initial target selection, bidirectional sampling, or processed-count progress is incomplete.", "Implement the Task 4 request, target_not_found, forward/backward, and actual processed-count rules."),
  );

  checks.push(
    hasRequestNumberSafety(focusModels)
      ? pass("request-number-safety", "domain-safe request numbers", "Duration and target timestamp are finite and inside the 0-600000ms business domain before conversion.")
      : fail("request-number-safety", "domain-safe request numbers", "Duration or target timestamp can reach Int conversion outside the safe business domain.", "Require finite duration in 0-600000ms and timestamp in 0...600000ms before Int conversion; reject Double(Int.*) guards."),
  );

  checks.push(
    hasActualMediaDuration(focusModels, focusAnalyzer)
      ? pass("actual-media-duration", "canonical end-exclusive media duration", "Actual duration drives metadata/progress while decode scheduling ends at the final in-range millisecond.")
      : fail("actual-media-duration", "canonical end-exclusive media duration", "Analysis lacks a validated canonical duration or schedules the exclusive duration endpoint.", "Keep actual duration for metadata/progress, require target < duration, and sample through max(0, duration - 1)."),
  );

  checks.push(
    hasManifestCheckpoint(focusModels, focusManifestStore, focusAnalyzer)
      ? pass("manifest-checkpoint", "private manifest and checkpoint", "Versioned manifests are stored privately, replaced atomically, checkpointed every 50 frames, and resumed only on exact metadata matches.")
      : fail("manifest-checkpoint", "private manifest and checkpoint", "Private manifest path, atomic replacement, 50-frame checkpointing, or exact resume metadata is missing.", "Write analysis.next.json under Application Support/video-focus and replace analysis.json only for matching checkpoints."),
  );

  checks.push(
    hasCancellation(focusManifestStore, focusJobRegistry, focusAnalyzer)
      ? pass("cancellation", "locked cancellation and cleanup", "Cancellation is lock-protected, checked before decode/checkpoint, and removes transient output only.")
      : fail("cancellation", "locked cancellation and cleanup", "Cancellation locking, loop checks, or transient-only cleanup is incomplete.", "Guard cancelled job IDs with NSLock and preserve source plus analysis.json."),
  );

  checks.push(
    hasSingleFlightIO(focusModels, focusManifestStore, focusJobRegistry, focusAnalyzer, swiftModule)
      ? pass("single-flight-io", "same-job and manifest I/O coordination", "Same-job analysis is single-flight and checkpoint/cancel I/O shares a per-job lock with in-lock cancellation recheck.")
      : fail("single-flight-io", "same-job and manifest I/O coordination", "Active-job ownership, deferred release, shared per-job I/O locking, or cancellation-safe cleanup is incomplete.", "Reject duplicate begin with job_already_running, defer finish, and serialize write/cleanup without holding the global lock."),
  );

  checks.push(
    hasAnalysisBridge(swiftModule)
      ? pass("analysis-bridge", "Expo analysis bridge", "The module exposes analyzeVideo, cancelJob, and real onProgress events.")
      : fail("analysis-bridge", "Expo analysis bridge", "The module bridge is missing a scoped analyzeVideo, cancelJob, or onProgress operation.", "Declare the event and both AsyncFunctions inside ChoreoVideoFocusModule.definition."),
  );

  checks.push(
    hasTask4ScopeBoundary({ focusModels, focusVisionDetector, focusManifestStore, focusJobRegistry, focusAnalyzer, swiftModule, focusCropPlanner, focusFrameCompositor })
      ? pass("scope-boundary", "Task 4 native scope", "Swift stays local, Apple Vision 2D-only, formation-independent, and free of obvious force unwraps.")
      : fail("scope-boundary", "Task 4 native scope", "Task 4 Swift contains a forbidden runtime/domain token or an obvious force unwrap.", "Remove Vision 3D, non-Apple runtimes, network processing, formation coupling, and force unwraps."),
  );

  checks.push(
    hasTask6CropPlanner(focusCropPlanner)
      ? pass("task6-crop-planner", "Task 6 crop planner", "FocusCropPlanner constants, pixel-ratio formula, bound shifts, malformed/lost rejection, and exact lost hold are present.")
      : fail("task6-crop-planner", "Task 6 crop planner", "FocusCropPlanner is missing required crop constants, pixel-ratio conversion, bound shifts, malformed/lost rejection, or exact lost hold.", "Add the exact constants, pixel-ratio formula, bound-shift logic, malformed/lost sample rejection, and prev.normalizedCrop hold in FocusCropPlanner.swift."),
  );

  checks.push(
    hasTask6FrameCompositor(focusFrameCompositor)
      ? pass("task6-frame-compositor", "Task 6 frame compositor", "FocusFrameCompositor validates output/crop/mask, converts coordinates, uses per-mask CIPixellate with normalized scale, composites before crop, and translates origin.")
      : fail("task6-frame-compositor", "Task 6 frame compositor", "FocusFrameCompositor is missing output-dimension validation, crop/mask validation, coordinate conversion, per-mask CIPixellate, compositing order, or origin translation.", "Add validation, top-left→CI conversion, CIPixellate per mask, compositing-before-crop, and origin translation in FocusFrameCompositor.swift."),
  );

  checks.push(
    hasSharedFramePrivacyGuard(focusFrameCompositor, focusRenderer, swiftModule)
      ? pass("shared-frame-privacy-guard", "shared per-frame privacy guard", "Preview and export share Vision face classification, conservative historical masks, expanded mosaics, and an empty-evidence rejection.")
      : fail("shared-frame-privacy-guard", "shared per-frame privacy guard", "Preview or export can bypass the shared per-frame Vision privacy decision or accept a frame without fresh historical or detected-face evidence.", "Route both preview and export through FocusFramePrivacyGuard; reject empty historical plus empty Vision evidence and only clear one unambiguous target-upper face outside mandatory review."),
  );

  checks.push(
    hasTask6PreviewBridge(swiftModule)
      ? pass("task6-preview-bridge", "Task 6 preview bridge", "ChoreoVideoFocusModule validates job/manifest/source, uses actual decoded time, bounded mask selection, 720 limit, and atomic replacement.")
      : fail("task6-preview-bridge", "Task 6 preview bridge", "ChoreoVideoFocusModule is missing job/manifest/source validation, actual decoded time, bounded mask selection, 720 limit, or atomic replacement.", "Add job/manifest/source validation, actualTimeSeconds guards, mask distance bound, 720 limit, and atomic replacement in ChoreoVideoFocusModule."),
  );

  checks.push(
    hasTask6PreviewWrapper(wrapperSource)
      ? pass("task6-preview-wrapper", "Task 6 preview wrapper", "TypeScript wrapper validates job/URI/time/aspect before native, rejects malformed responses, and exposes renderPreviewFrame.")
      : fail("task6-preview-wrapper", "Task 6 preview wrapper", "TypeScript wrapper is missing job ID regex, URI validation, time/aspect guards, response validation, or renderPreviewFrame exposure.", "Add JOB_ID_PATTERN, URI/time/aspect validation, response guards, and renderPreviewFrame in ChoreoVideoFocus.ts."),
  );

  const task7Checks = evaluateTask7NativeExport(
    focusRenderer,
    focusManifestStore,
    focusJobRegistry,
    swiftModule,
    focusFrameCompositor,
  );
  for (const check of task7Checks) {
    checks.push(
      check.ok
        ? pass(check.id, check.id.replaceAll("-", " "), "Task 7 semantic export guarantee is present.")
        : fail(check.id, check.id.replaceAll("-", " "), "A required Task 7 semantic export guarantee is missing.", "Restore the corresponding renderer, containment, or Expo bridge guard."),
    );
  }

  checks.push(
    hasTask7NativeExport(focusRenderer, focusManifestStore, focusJobRegistry, swiftModule, focusFrameCompositor) && task7Checks.every((check) => check.ok)
      ? pass("task7-native-export", "Task 7 native export", "The native renderer validates requests, renders every frame through the shared compositor with Vision face safety, preserves audio, reports progress, cancels safely, finalizes atomically, and deletes only owned artifacts.")
      : fail("task7-native-export", "Task 7 native export", "FocusRenderer or its bridge is missing a required export, audio, privacy, cleanup, or containment guarantee.", "Implement FocusRenderer.swift plus the manifest-store, registry, and Expo bridge contracts for Task 7 export."),
  );

  checks.push(
    stripPodspecComments(podspec).includes("ExpoModulesCore") &&
      podspec.includes(":ios => '15.1'") &&
      podspec.includes("s.swift_version  = '5.9'") &&
      podspec.includes("'ios/**/*.{h,m,mm,swift}'") &&
      podspecDependencies.length === 1 &&
      podspecDependencies[0] === "ExpoModulesCore"
      ? pass("podspec", "iOS podspec", "The podspec targets iOS 15.1 with ExpoModulesCore only.")
      : fail(
          "podspec",
          "iOS podspec",
          extraPodspecDependencies.length > 0
            ? `ChoreoVideoFocus.podspec declares unexpected dependency/dependencies: ${extraPodspecDependencies.join(", ")}.`
            : "ChoreoVideoFocus.podspec must declare exactly one ExpoModulesCore dependency.",
          extraPodspecDependencies.length > 0
            ? `Remove the extra podspec dependency declaration(s): ${extraPodspecDependencies.join(", ")}.`
            : "Declare exactly `s.dependency 'ExpoModulesCore'` in the podspec.",
        ),
  );

  const missingOps = getMissingWrapperOperations(wrapperSource);
  checks.push(
    moduleIndex.includes('requireNativeModule("ChoreoVideoFocus")') &&
      wrapperSource.includes('requireNativeModule?.("ChoreoVideoFocus")') &&
      missingOps.length === 0
      ? pass("js-bridge", "JS bridge", "Native module export and app wrapper both reference ChoreoVideoFocus with all required operations.")
      : missingOps.length > 0
        ? fail(
            "js-bridge",
            "JS bridge",
            `App wrapper is missing required operation(s): ${missingOps.join(", ")}.`,
            `Add ${missingOps.join(", ")} to the app wrapper.`,
          )
        : fail(
            "js-bridge",
            "JS bridge",
            "modules/choreo-video-focus/src/index.ts does not require ChoreoVideoFocus or the app wrapper is missing.",
            'Call `requireNativeModule("ChoreoVideoFocus")` from the package index and export it from `src/native/ChoreoVideoFocus.ts`.',
          ),
  );

  checks.push(
    packageJson?.dependencies?.["choreo-video-focus"] === "file:modules/choreo-video-focus"
      ? pass("package-dependency", "local package dependency", "choreo-video-focus is linked from modules/choreo-video-focus.")
      : fail(
          "package-dependency",
          "local package dependency",
          "choreo-video-focus is not linked as the required local package dependency.",
          'Add `"choreo-video-focus": "file:modules/choreo-video-focus"` and run `npm.cmd install ./modules/choreo-video-focus`.',
        ),
  );

  checks.push(
    modulePackageJson?.name === "choreo-video-focus" &&
      modulePackageJson?.dependencies?.["expo-modules-core"] === "*" &&
      Object.keys(modulePackageJson?.dependencies ?? {}).length === 1
      ? pass("module-package", "module package", "choreo-video-focus depends on ExpoModulesCore only.")
      : fail(
          "module-package",
          "module package",
          "The module package identity or ExpoModulesCore-only dependency is missing.",
          "Create the choreo-video-focus package metadata with ExpoModulesCore as its only dependency.",
        ),
  );

  return { ok: checks.every((check) => check.ok), checks };
}

export async function createVideoFocusNativeReadinessReport(rootDir = ROOT) {
  return evaluateVideoFocusNativeReadiness({
    packageJson: await readJson(join(rootDir, "package.json")),
    modulePackageJson: await readJson(join(rootDir, "modules/choreo-video-focus/package.json")),
    moduleConfig: await readJson(join(rootDir, "modules/choreo-video-focus/expo-module.config.json")),
    swiftModule: await readText(join(rootDir, "modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift")),
    focusModels: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusModels.swift")),
    focusVisionDetector: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusVisionDetector.swift")),
    focusManifestStore: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusManifestStore.swift")),
    focusJobRegistry: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusJobRegistry.swift")),
    focusAnalyzer: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusAnalyzer.swift")),
    focusCropPlanner: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusCropPlanner.swift")),
    focusFrameCompositor: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusFrameCompositor.swift")),
    focusRenderer: await readText(join(rootDir, "modules/choreo-video-focus/ios/FocusRenderer.swift")),
    podspec: await readText(join(rootDir, "modules/choreo-video-focus/ios/ChoreoVideoFocus.podspec")),
    moduleIndex: await readText(join(rootDir, "modules/choreo-video-focus/src/index.ts")),
    wrapperSource: await readText(join(rootDir, "src/native/ChoreoVideoFocus.ts")),
  });
}

export function formatVideoFocusNativeReadinessReport(report) {
  const lines = ["ChoreoVideoFocus iOS native readiness check"];
  for (const check of report.checks) {
    lines.push(`${check.ok ? "OK" : "FAIL"} ${check.label}: ${check.detail}`);
    if (!check.ok) lines.push(`  fix: ${check.fix}`);
  }
  lines.push(report.ok ? "Result: ChoreoVideoFocus has the distinct Apple-only Task 4 analysis source structure." : "Result: fix the failed checks above before using ChoreoVideoFocus.");
  return lines.join("\n");
}

async function main() {
  const report = await createVideoFocusNativeReadinessReport();
  console.log(formatVideoFocusNativeReadinessReport(report));
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
