import {
  analyzeFormationLayout,
  centerFormationDancers,
  getProjectDancerCount,
} from "../src/utils/formationLayout";
import type { FormationDancer } from "../src/types/formation";

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertNear(actual: number, expected: number, message: string): void {
  if (Math.abs(actual - expected) > 0.01) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

const projectCount = getProjectDancerCount({
  formations: [
    { dancers: [{ id: 1 }, { id: 2 }, { id: 3 }] },
    { dancers: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }] },
  ],
  formationMarkers: [{ expectedPeople: 8 }, { expectedPeople: 4 }],
  choreographyDancerCount: 0,
});
assertEqual(projectCount, 8, "project dancer count uses max formation/marker count");

const forwardLayout = analyzeFormationLayout([
  { x: 20, y: 90 },
  { x: 40, y: 92 },
  { x: 60, y: 91 },
  { x: 80, y: 93 },
]);
assertEqual(forwardLayout.tooFarForward, true, "average y flags forward layout");
assertEqual(forwardLayout.shouldWarn, true, "forward layout warns");

const compressedFront = analyzeFormationLayout([
  { x: 20, y: 72 },
  { x: 40, y: 75 },
  { x: 60, y: 76 },
  { x: 80, y: 74 },
]);
assertEqual(compressedFront.compressedFrontBand, true, "narrow front band warns");

const dancers: FormationDancer[] = [
  { id: 1, name: "1", x: 20, y: 88 },
  { id: 2, name: "2", x: 35, y: 92 },
  { id: 3, name: "3", x: 50, y: 90 },
];
const centered = centerFormationDancers(dancers);
const centeredLayout = analyzeFormationLayout(centered);
assertNear(centeredLayout.avgX, 50, "centered x average");
assertNear(centeredLayout.avgY, 62, "centered y average");
assertNear(centered[1].x - centered[0].x, 15, "relative x spacing preserved");
assertNear(centered[1].y - centered[0].y, 4, "relative y spacing preserved");
