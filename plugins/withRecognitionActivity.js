const { withXcodeProject } = require("expo/config-plugins");

// Swift 和 plist 都留在 ios/ 之外。expo prebuild --clean 重新生成项目时不会把它们删掉。
function installTarget(project, entry, version = "0.1.0", buildNumber = "1") {
  const objects = project.hash.project.objects;
  const name = entry.targetName;
  const existing = Object.values(objects.PBXNativeTarget).find(t => t.name?.replaceAll('"', '') === name);
  if (existing) {
    const list = objects.XCConfigurationList[existing.buildConfigurationList];
    for (const { value } of list.buildConfigurations) {
      const settings = objects.XCBuildConfiguration[value].buildSettings;
      settings.MARKETING_VERSION = version;
      settings.CURRENT_PROJECT_VERSION = buildNumber;
    }
    return;
  }
  // The single-target Expo template omits both empty sections. node-xcode only links existing sections.
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const target = project.addTarget(name, "app_extension", name, entry.bundleIdentifier);
  const files = ["../modules/choreo-pose/ios/RecognitionAttributes.swift", "../widgets/RecognitionWidget.swift"];
  const { buildPhase: sources } = project.addBuildPhase(files, "PBXSourcesBuildPhase", "Sources", target.uuid);
  for (const item of sources.files) {
    const ref = objects.PBXFileReference[objects.PBXBuildFile[item.value].fileRef];
    ref.sourceTree = "SOURCE_ROOT";
    delete ref.explicitFileType;
  }
  const product = objects.PBXFileReference[target.pbxNativeTarget.productReference];
  delete product.lastKnownFileType;
  delete product.fileEncoding;
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
  project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
  const list = objects.XCConfigurationList[target.pbxNativeTarget.buildConfigurationList];
  for (const { value } of list.buildConfigurations) {
    Object.assign(objects.XCBuildConfiguration[value].buildSettings, {
      INFOPLIST_FILE: '"../widgets/Info.plist"',
      APPLICATION_EXTENSION_API_ONLY: "YES",
      IPHONEOS_DEPLOYMENT_TARGET: "16.4",
      SWIFT_VERSION: "5.0",
      TARGETED_DEVICE_FAMILY: '"1,2"',
      MARKETING_VERSION: version,
      CURRENT_PROJECT_VERSION: buildNumber,
      GENERATE_INFOPLIST_FILE: "NO",
    });
  }
}

module.exports = config => withXcodeProject(config, cfg => {
  const entry = cfg.extra.eas.build.experimental.ios.appExtensions.find(e => e.targetName === "ChoreoRecognition");
  installTarget(cfg.modResults, entry, cfg.version, cfg.ios.buildNumber);
  return cfg;
});
module.exports.installTarget = installTarget;
