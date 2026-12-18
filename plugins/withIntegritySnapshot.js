// 任务 H-3：在主 target 末尾加一个 Run Script 阶段，链接之后、CodeSign 之前
// 生成关键函数序言快照，写进 .app 根目录（随后被签名封存进 CodeResources）。
const { withXcodeProject } = require("expo/config-plugins");

const PHASE_NAME = "[ChoreoStage] Generate integrity prologue snapshot";
const SNAPSHOT_FILE = "choreo-integrity-prologue.json";

const SHELL_SCRIPT = [
  "set -e",
  'BIN="${TARGET_BUILD_DIR}/${EXECUTABLE_PATH}"',
  `OUT="\${TARGET_BUILD_DIR}/\${UNLOCALIZED_RESOURCES_FOLDER_PATH}/${SNAPSHOT_FILE}"`,
  'if [ -n "$NODE_BINARY" ]; then NODE="$NODE_BINARY"; else NODE="$(command -v node)"; fi',
  '"$NODE" "${PROJECT_DIR}/../scripts/generate-prologue-snapshot.mjs" "$BIN" "$OUT"',
].join("\n");

function withIntegritySnapshot(config) {
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    const target = project.getFirstTarget().uuid;
    const phases = project.hash.project.objects.PBXShellScriptBuildPhase ?? {};
    const exists = Object.values(phases).some(
      (phase) => typeof phase === "object" && phase.name === `"${PHASE_NAME}"`,
    );
    if (!exists) {
      project.addBuildPhase([], "PBXShellScriptBuildPhase", PHASE_NAME, target, {
        shellPath: "/bin/sh",
        shellScript: SHELL_SCRIPT,
      });
    }
    return cfg;
  });
}

module.exports = withIntegritySnapshot;
module.exports.PHASE_NAME = PHASE_NAME;
module.exports.SNAPSHOT_FILE = SNAPSHOT_FILE;
