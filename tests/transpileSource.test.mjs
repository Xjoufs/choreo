import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { harness } from "./support/guidedWorkflowHarness.mjs";
import { createTranspiler } from "./support/transpileSource.mjs";

test("相同文件和源码只转译一次，同长度的编辑和还原都立即生效", t => {
  const compile = t.mock.fn(ts.transpileModule);
  const transpile = createTranspiler(compile);
  const a = "export const value: number = 1;";
  const b = "export const value: number = 2;";
  const one = transpile("a.ts", a);
  assert.equal(transpile("a.ts", a), one);
  assert.equal(compile.mock.callCount(), 1);
  assert.match(transpile("a.ts", b), /exports.value = 2;/);
  assert.equal(transpile("a.ts", a), one);
  assert.equal(compile.mock.callCount(), 3);
  assert.match(transpile("b.tsx", "export const view = <View />;"), /react\/jsx-runtime/);
  assert.equal(transpile("a.ts", a), one);
  assert.equal(compile.mock.callCount(), 4);
});

test("不同向导实例不共享挂起的导航动作或作品状态", () => {
  const a = harness(), b = harness();
  const file = "src/state/pendingFormationOpen.ts";
  const action = a.load(file);
  action.setPendingFormationOpen("first");
  a.dispatch({ type: "RENAME_PROJECT", payload: "仅第一个作品" });
  assert.equal(a.load(file), action);
  assert.notEqual(b.load(file), action);
  assert.equal(b.load(file).takePendingFormationOpen(), null);
  assert.equal(action.takePendingFormationOpen(), "first");
  assert.equal(a.state.choreography.title, "仅第一个作品");
  assert.notEqual(b.state.choreography.title, a.state.choreography.title);
});
