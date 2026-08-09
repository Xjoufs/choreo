import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { checkProductBoundary } from "../scripts/check-product-boundary.mjs";

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "choreostage-boundary-"));
  await mkdir(join(root, "app"), { recursive: true });
  await mkdir(join(root, "src", "native"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ dependencies: { "choreo-pose": "file:modules/choreo-pose" } }),
  );
  await writeFile(
    join(root, "package-lock.json"),
    JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { "choreo-pose": "file:modules/choreo-pose" } } } }),
  );
  for (const route of ["_layout.tsx", "index.tsx", "editor.tsx", "formation-viewer.tsx", "settings.tsx"]) {
    await writeFile(join(root, "app", route), "export default function Route() { return null; }\n");
  }
  await mkdir(join(root, "app", "formation"), { recursive: true });
  await writeFile(
    join(root, "app", "formation", "[formationId].tsx"),
    'import FormationEditorScreen from "../../src/screens/FormationEditorScreen";\nexport default function FormationRoute() { return <FormationEditorScreen />; }\n',
  );
  await writeFile(join(root, "src", "native", "ChoreoPose.ts"), "export const moduleName = 'ChoreoPose';\n");
  return root;
}

async function run() {
  const cleanRoot = await createFixture();
  try {
    assert.deepEqual(await checkProductBoundary(cleanRoot), []);

    await writeFile(join(cleanRoot, "app", "focus-video.tsx"), "export default function FocusVideo() { return null; }\n");
    assert.ok(
      (await checkProductBoundary(cleanRoot)).includes("Retired route exists: app/focus-video.tsx"),
      "a restored focused-video route must fail the product boundary",
    );
  } finally {
    await rm(cleanRoot, { recursive: true, force: true });
  }

  const workflowRoot = await createFixture();
  try {
    await mkdir(join(workflowRoot, "agent_workspace"));
    assert.ok(
      (await checkProductBoundary(workflowRoot)).includes("Retired workflow root exists: agent_workspace"),
      "a restored workflow ledger must fail the product boundary",
    );
  } finally {
    await rm(workflowRoot, { recursive: true, force: true });
  }

  const dependencyRoot = await createFixture();
  try {
    await writeFile(
      join(dependencyRoot, "package.json"),
      JSON.stringify({
        dependencies: {
          "choreo-pose": "file:modules/choreo-pose",
          "choreo-video-focus": "file:modules/choreo-video-focus",
        },
      }),
    );
    assert.ok(
      (await checkProductBoundary(dependencyRoot)).includes("Retired dependency exists: choreo-video-focus"),
      "a restored focused-video package must fail the product boundary",
    );
  } finally {
    await rm(dependencyRoot, { recursive: true, force: true });
  }

  const lockDependencyRoot = await createFixture();
  try {
    await writeFile(
      join(lockDependencyRoot, "package-lock.json"),
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { "choreo-pose": "file:modules/choreo-pose" } },
          "modules/choreo-video-focus": { version: "0.1.0" },
        },
      }),
    );
    assert.ok(
      (await checkProductBoundary(lockDependencyRoot)).includes("Retired lockfile dependency exists: choreo-video-focus"),
      "a restored focused-video lockfile entry must fail the product boundary",
    );
  } finally {
    await rm(lockDependencyRoot, { recursive: true, force: true });
  }

  const webRouteRoot = await createFixture();
  try {
    await writeFile(join(webRouteRoot, "app", "demo.tsx"), "export default function Demo() { return null; }\n");
    assert.ok(
      (await checkProductBoundary(webRouteRoot)).includes("Unexpected app route exists: app/demo.tsx"),
      "a restored Web recognition route must fail the product boundary",
    );
  } finally {
    await rm(webRouteRoot, { recursive: true, force: true });
  }

  const siblingFormationRouteRoot = await createFixture();
  try {
    await writeFile(
      join(siblingFormationRouteRoot, "app", "formation", "new.tsx"),
      "export default function NewFormation() { return null; }\n",
    );
    assert.ok(
      (await checkProductBoundary(siblingFormationRouteRoot)).includes(
        "Unexpected app route exists: app/formation/new.tsx",
      ),
      "a sibling formation route must fail the product boundary",
    );
  } finally {
    await rm(siblingFormationRouteRoot, { recursive: true, force: true });
  }

  const deeperFormationRouteRoot = await createFixture();
  try {
    await mkdir(join(deeperFormationRouteRoot, "app", "formation", "history"));
    await writeFile(
      join(deeperFormationRouteRoot, "app", "formation", "history", "index.tsx"),
      "export default function FormationHistory() { return null; }\n",
    );
    assert.ok(
      (await checkProductBoundary(deeperFormationRouteRoot)).includes(
        "Unexpected app route exists: app/formation/history/index.tsx",
      ),
      "a deeper formation route must fail the product boundary",
    );
  } finally {
    await rm(deeperFormationRouteRoot, { recursive: true, force: true });
  }

  const thickFormationRouteRoot = await createFixture();
  try {
    await writeFile(
      join(thickFormationRouteRoot, "app", "formation", "[formationId].tsx"),
      'import FormationEditorScreen from "../../src/screens/FormationEditorScreen";\nconst extra = 1;\nconsole.log(extra);\nexport default function FormationRoute() { return <FormationEditorScreen />; }\n',
    );
    assert.ok(
      (await checkProductBoundary(thickFormationRouteRoot)).includes(
        "Nested formation route must render FormationEditorScreen only: app/formation/[formationId].tsx",
      ),
      "the allowed nested route must remain a thin FormationEditorScreen route",
    );
  } finally {
    await rm(thickFormationRouteRoot, { recursive: true, force: true });
  }

  const webDependencyRoot = await createFixture();
  try {
    await writeFile(
      join(webDependencyRoot, "package.json"),
      JSON.stringify({
        dependencies: {
          "choreo-pose": "file:modules/choreo-pose",
          "@mediapipe/tasks-vision": "0.10.35",
          "react-native-webview": "13.15.0",
        },
      }),
    );
    assert.deepEqual(
      (await checkProductBoundary(webDependencyRoot)).filter((issue) => issue.startsWith("Retired Web dependency exists:")),
      [
        "Retired Web dependency exists: @mediapipe/tasks-vision",
        "Retired Web dependency exists: react-native-webview",
      ],
    );
  } finally {
    await rm(webDependencyRoot, { recursive: true, force: true });
  }
}

await run();
console.log("activeProductBoundary.test.mjs: all tests passed");
