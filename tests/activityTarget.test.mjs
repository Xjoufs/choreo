import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const xcode = require("xcode");
const { expo } = require("../app.json");

test("Duo rotation and iPad multitasking are both enabled", () => {
  assert.equal(expo.orientation, "default");
  assert.equal(expo.ios.supportsTablet, true);
  assert.equal(expo.ios.requireFullScreen, false);
});

test("the generated iOS project embeds one Live Activity target with matching sources", () => {
  assert.equal(expo.ios.infoPlist.NSSupportsLiveActivities, true);
  const [entry] = expo.extra.eas.build.experimental.ios.appExtensions;
  assert.equal(entry.bundleIdentifier, expo.ios.bundleIdentifier + ".activity");
  assert.ok(expo.plugins.includes("./plugins/withRecognitionActivity"));
  const { installTarget } = require("../plugins/withRecognitionActivity");
  const root = mkdtempSync(join(tmpdir(), "choreo-target-"));
  try {
    const file = join(root, "project.pbxproj");
    writeFileSync(file, execFileSync("tar", ["-xOf", "node_modules/expo/template.tgz", "package/ios/HelloWorld.xcodeproj/project.pbxproj"]));
    const project = xcode.project(file).parseSync();
    installTarget(project, entry);
    installTarget(project, entry, "0.2.0", "42");
    writeFileSync(file, project.writeSync());
    const roundTrip = xcode.project(file).parseSync();
    const objects = roundTrip.hash.project.objects;
    const targets = Object.values(objects.PBXNativeTarget).filter(t => t.name?.replaceAll('"','') === entry.targetName);
    assert.equal(targets.length, 1);
    const [target] = targets;
    const host = roundTrip.getFirstTarget().firstTarget;
    assert.ok(host.dependencies.some(d => objects.PBXNativeTarget[objects.PBXTargetDependency[d.value]?.target] === target));
    const embed = host.buildPhases.map(p => objects.PBXCopyFilesBuildPhase[p.value]).filter(p => Number(p?.dstSubfolderSpec) === 13);
    assert.equal(embed.length, 1);
    assert.equal(objects.PBXBuildFile[embed[0].files[0].value].fileRef, target.productReference);
    const configs = objects.XCConfigurationList[target.buildConfigurationList].buildConfigurations;
    assert.equal(configs.length, 2);
    for (const item of configs) {
      const settings = objects.XCBuildConfiguration[item.value].buildSettings;
      assert.equal(settings.PRODUCT_BUNDLE_IDENTIFIER.replaceAll('"', ''), entry.bundleIdentifier);
      assert.equal(settings.TARGETED_DEVICE_FAMILY, '"1,2"');
      assert.equal(settings.SKIP_INSTALL, "YES");
      assert.equal(String(settings.CURRENT_PROJECT_VERSION), "42");
      assert.equal(settings.MARKETING_VERSION, "0.2.0");
      assert.ok(readFileSync(settings.INFOPLIST_FILE.replaceAll('"','').replace(/^\.\.\//,''), "utf8").includes("com.apple.widgetkit-extension"));
    }
    const sources = target.buildPhases.map(p => objects.PBXSourcesBuildPhase[p.value]).find(Boolean);
    for (const item of sources.files) {
      const ref = objects.PBXFileReference[objects.PBXBuildFile[item.value].fileRef];
      assert.equal(ref.sourceTree, "SOURCE_ROOT", "resolve references outside generated ios/ from the project root");
      assert.equal(ref.explicitFileType, undefined);
    }
    const files = sources.files.map(f => objects.PBXFileReference[objects.PBXBuildFile[f.value].fileRef].path.replaceAll('"',''));
    assert.deepEqual(files.sort(), ["../modules/choreo-pose/ios/RecognitionAttributes.swift", "../widgets/RecognitionWidget.swift"]);
  } finally { rmSync(root, {recursive:true,force:true}); }
});
