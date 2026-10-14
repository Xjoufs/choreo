import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const sourceRoot = process.env.CHOREO_SOURCE_ROOT ?? process.cwd();
let harnessSource = readFileSync(path.join(sourceRoot, "tests/projectLifecycle.test.mjs"), "utf8")
  .replace('import test from "node:test";', 'const test = () => {};')
  .replace('createRequire(import.meta.url)', `createRequire(${JSON.stringify(pathToFileURL(path.join(sourceRoot, "package.json")).href)})`)
  .replace('const filename = path.resolve(file);', `const filename = path.resolve(${JSON.stringify(sourceRoot)}, file);`);
harnessSource += "\nexport { harness, projectState, editorState, formation };\n";
const { harness, projectState, editorState, formation } = await import(`data:text/javascript;base64,${Buffer.from(harnessSource).toString("base64")}`);

for (const title of [123, { text: "Imported title" }, ["Imported title"]]) {
  test(`R-L01 import rejects a non-string title (${Array.isArray(title) ? "array" : typeof title}) before restoring project data`, () => {
    const h = harness();
    const file = JSON.parse(h.storage.exportProjectJSON(projectState(), editorState()));
    file.project.title = title;
    assert.equal(h.storage.importProjectJSON(JSON.stringify(file)), null);
  });
}

for (const project of [123, "Imported title", []]) {
  test(`R-L01 import rejects a non-object project (${Array.isArray(project) ? "array" : typeof project})`, () => {
    const h = harness();
    assert.equal(h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project })), null);
  });
}

test("R-L01 importing then saving malformed metadata cannot make all saved projects unreadable on restart", async () => {
  const h = harness();
  const original = projectState("existing", "Existing saved project");
  original.choreography.formations = [formation("existing-formation", 0)];
  await h.storage.saveProject(original, editorState());
  const file = JSON.parse(h.storage.exportProjectJSON(projectState(), editorState()));
  file.project.title = 123;
  h.importJSON = JSON.stringify(file);
  const hook = h.load("src/hooks/useProjectFileActions.ts").useProjectFileActions;
  await h.render(hook).importProject();
  const restore = h.actions.find((action) => action.type === "RESTORE_PROJECT_DATA");
  if (restore) {
    const { choreographyReducer, initialChoreographyState } = h.load("src/state/ChoreographyContext.tsx");
    const imported = choreographyReducer(initialChoreographyState, restore);
    await h.storage.saveProject(imported, editorState());
  }
  const reopened = harness(h.disk);
  const entries = await reopened.storage.getProjectList();
  assert.ok(entries.some((entry) => entry.id === "existing"));
  assert.equal(restore, undefined, "invalid file must not replace the active project");
  assert.ok(h.alerts.some((alert) => alert[0] === "导入失败"));
});

test("R-L01 old project files with omitted or null metadata still use existing restore defaults", () => {
  const h = harness();
  for (const project of [{}, { title: null, bpm: null, timeSignature: null }]) {
    const file = h.storage.importProjectJSON(JSON.stringify({ version: "0.1.0", project }));
    assert.ok(file);
    const restored = h.load("src/services/projectRestore.ts").projectFileToRestoreData(file,
      { videoInfo: null, videoStatus: "none" });
    assert.deepEqual(restored.choreography.project,
      { title: "Contemporary Piece", bpm: 120, timeSignature: "4/4" });
  }
});
