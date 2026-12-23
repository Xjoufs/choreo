// 保存失败时的说明：先说修改还在，再说原因和能做什么（2026-12-23 盲审：原来只有「项目保存失败」）。
import assert from "node:assert/strict";
import test from "node:test";

import { describeSaveError } from "../src/text/saveErrorText";

test("a full disk or a browser storage quota is named as running out of space", () => {
  for (const caught of [
    new Error("disk full"),
    new Error("database or disk is full (code 13 SQLITE_FULL)"),
    Object.assign(new Error("The quota has been exceeded."), { name: "QuotaExceededError" }),
    { name: "QuotaExceededError", message: "" },
    "ENOSPC: no space left on device",
  ]) {
    const text = describeSaveError(caught);
    assert.match(text, /存储空间不够/);
    assert.match(text, /修改还在/);
    assert.doesNotMatch(text, /技术信息/);
  }
});

test("any other failure says the changes are still there and carries the technical message", () => {
  const text = describeSaveError(new Error("AsyncStorage.setItem rejected: unknown"));
  assert.match(text, /修改还在/);
  assert.match(text, /再试一次/);
  assert.match(text, /技术信息：AsyncStorage\.setItem rejected: unknown/);
  assert.doesNotMatch(describeSaveError(undefined), /技术信息/);
});
