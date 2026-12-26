import assert from "node:assert/strict";
import test from "node:test";

import { setTxLocale, tx } from "../src/i18n/tx";

// 盲审第十轮复查：自己起的名字后面多一个空格，「副歌 跟着改到 0:36–0:51」。
test("占位后面的空格只留给数字和字母：换进来的是汉字就去掉", () => {
  assert.equal(tx("，{0} 跟着改到 {1}", "队形 3", "0:36–0:51"), "，队形 3 跟着改到 0:36–0:51");
  assert.equal(tx("，{0} 跟着改到 {1}", "Bridge", "0:36–0:51"), "，Bridge 跟着改到 0:36–0:51");
  assert.equal(tx("，{0} 跟着改到 {1}", "副歌", "0:36–0:51"), "，副歌跟着改到 0:36–0:51");
  assert.equal(tx("，{0} 跟着改到 {1}", "第 2 段副歌", "0:36"), "，第 2 段副歌跟着改到 0:36", "名字里面的空格不动");
  assert.equal(tx("把 {0} 和 {1} 对调", "主歌", 3), "把主歌和 3 对调");
  assert.equal(tx("“{0}”改到 {1}", "副歌"), "“副歌”改到 {1}", "没给值的占位原样留着");
  assert.equal(tx("只看 {0} 号 {1}", 2, "小明"), "只看 2 号 小明", "名字和编号特意隔开");
  setTxLocale("en");
  try {
    assert.equal(tx("，{0} 跟着改到 {1}", "副歌", "0:36"), "; 副歌 is now 0:36");
  } finally { setTxLocale("zh"); }
});
