import assert from "node:assert/strict";
import test from "node:test";

import { setTxLocale } from "../src/i18n/tx";
import { displayFormationName, displayFormationNameIn, displayShapeLabel, formationShortName, numberedFormationName, spokenFormationName } from "../src/text/displayNames";

// 2026-12-23 盲审 2.5：7 个识别出来的队形中间「存此刻」插了一个以后，时间条和「队形 5 / 8」按位置数 1–8，
// 卡片、标签、标题却照存着的名字显示「队形 5 · 斜线」「队形 6 · 三角形」：时间条标 6 的那段，卡片写 5。
// 存着的名字不改写；自动名里的编号在显示的那一刻换成队形现在按时间排第几。
const STORED = ["队形 1 · 一排", "队形 2 · 方阵", "队形 3 · 方阵", "队形 4 · 方阵", "新队形 0:27 · 方阵", "队形 5 · 斜线", "队形 6 · 三角形", "队形 7 · 方阵"];

// 盲审第八轮 2.9 / 3.20：新加的那个写着「新队形 0:27」，一排「1 · 一排」「2 · 方阵」里只有它看不出是第几个。
test("自动名「队形 N · 形状」和新加的「新队形 0:27」都按队形现在的位置显示，存着的名字不动", () => {
  const stored = [...STORED];
  assert.deepEqual(stored.map((name, index) => displayFormationName(name, index + 1)),
    ["队形 1 · 一排", "队形 2 · 方阵", "队形 3 · 方阵", "队形 4 · 方阵", "队形 5 · 方阵", "队形 6 · 斜线", "队形 7 · 三角形", "队形 8 · 方阵"]);
  assert.deepEqual(stored, STORED, "显示是现算的，存着的名字不改写");
});

test("英文界面显示同一套编号", () => {
  setTxLocale("en");
  try {
    assert.deepEqual(STORED.map((name, index) => displayFormationName(name, index + 1)).slice(4),
      ["Formation 5 · grid", "Formation 6 · diagonal", "Formation 7 · triangle", "Formation 8 · grid"]);
    assert.equal(displayFormationName("队形 2", 3), "Formation 3");
    assert.equal(displayFormationName("新队形 0:27", 3), "Formation 3 · added");
    assert.equal(displayFormationName("新队形 0:27"), "New formation 0:27");
    assert.equal(displayFormationName("Formation 5 · Chorus", 7), "Formation 7 · Chorus");
    assert.equal(spokenFormationName("闪电结尾", 10), "Formation 10 · 闪电结尾");
  } finally {
    setTxLocale("zh");
  }
});

test("没有形状后缀的自动名、副本、旧的 2-1-2 后缀同样按位置；用户自己起的名字原样", () => {
  // 手工项目「队形 1」「队形 2」「队形 3」删掉中间一个：剩下的「队形 3」现在排第 2。
  assert.equal(displayFormationName("队形 3", 2), "队形 2");
  assert.equal(displayFormationName("队形 3 · 一排 (副本)", 4), "队形 4 · 一排 (副本)");
  assert.equal(displayFormationName("队形 19 · 2-1-2", 20), "队形 20 · 2-1-2（前后错开）");
  for (const name of ["副歌 · 我的排法", "新队形 副歌", "队形三", "第 3 个队形", "队形 3 号位", "队形 (已修复)", ""]) {
    assert.equal(displayFormationName(name, 9), name, name);
  }
  assert.equal(displayFormationName("新队形 3:05", 9), "队形 9 · 新加");
  assert.equal(displayFormationName("新队形 3:05.87", 9), "队形 9 · 新加", "旧作品里写到百分之一秒的也算");
  // 「队形 N · 随便什么」从名字上分不出是不是用户自己打的：和删除队形时重排编号的规则一样，都当自动名。
  assert.equal(displayFormationName("队形 3 · 我的排法", 9), "队形 9 · 我的排法");
});

test("不给位置（名字不在哪一份队形里）或位置不是正整数时，按存着的编号显示", () => {
  assert.equal(displayFormationName("队形 5 · 斜线"), "队形 5 · 斜线");
  for (const position of [0, -1, 2.5, Number.NaN]) assert.equal(displayFormationName("队形 5 · 斜线", position), "队形 5 · 斜线", String(position));
});

test("手里只有队形和它所在的那份队形时，位置按时间先后数，不看数组顺序", () => {
  // ADD_FORMATION 是接在数组末尾的：数组顺序不一定是时间顺序。
  const formations = [
    { name: "队形 1 · 一排", videoTime: 0 }, { name: "队形 5 · 斜线", videoTime: 28 },
    { name: "队形 4 · 方阵", videoTime: 20 }, { name: "新队形 0:27 · 方阵", videoTime: 27 },
  ];
  assert.deepEqual(formations.map((formation) => displayFormationNameIn(formation, formations)),
    ["队形 1 · 一排", "队形 4 · 斜线", "队形 2 · 方阵", "队形 3 · 方阵"]);
});

// 盲审第七轮 2.7 / 4.20：队形改名为「开场」「V字」，换位时标题还是「换位中：队形 1 → 队形 2」。
test("一行里写两个队形时：起过名字的写名字，没起过的只写「队形 N」，太长的名字只留开头", () => {
  assert.equal(formationShortName("开场", 1), "开场");
  assert.equal(formationShortName("队形 7 · 倒 V 字形", 3), "队形 3");
  assert.equal(formationShortName("队形 7 · 一排 (副本)", 3), "队形 3");
  assert.equal(formationShortName("新队形 0:49 · 方阵", 8), "队形 8", "那是加进来时的时刻，不是它现在的时间");
  assert.equal(formationShortName("", 2), "队形 2");
  assert.equal(formationShortName("副歌第二遍大家往前冲的那一下", 2), "副歌第二遍大家往前冲的那…");
  setTxLocale("en");
  try {
    assert.equal(formationShortName("队形 7 · 一排", 3), "Formation 3");
  } finally {
    setTxLocale("zh");
  }
});

// 真实素材识别出来的名字大多是「队形 2 · 2-1-2（前后错开）」这么长：标签和标题里只剩「队形 2 · 2…」，看不出是什么形状。
test("地方窄的标签和标题：不写「队形」两个字，每个名字前面都有第几个，用户起的也一样", () => {
  assert.equal(numberedFormationName("队形 7 · 前 2 后 3", 1), "1 · 前 2 后 3");
  assert.equal(numberedFormationName("队形 7 · 一排 (副本)", 3), "3 · 一排 (副本)");
  assert.equal(numberedFormationName("队形 7", 3), "队形 3", "只剩一个数字就看不懂了");
  assert.equal(numberedFormationName("新队形 0:49 · 方阵", 8), "8 · 方阵");
  assert.equal(numberedFormationName("新队形 0:49", 8), "8 · 新加");
  assert.equal(numberedFormationName("开场", 1), "1 · 开场");
  assert.equal(numberedFormationName("", 1), "");
  assert.equal(spokenFormationName("开场", 1), "队形 1 · 开场", "读屏念全：念「1 点 开场」听不出 1 是什么");
  assert.equal(spokenFormationName("队形 7", 3), "队形 3");
  setTxLocale("en");
  try {
    assert.equal(numberedFormationName("队形 7 · 一排", 3), "3 · row");
  } finally {
    setTxLocale("zh");
  }
});

// 盲审第八轮 1.28：拖动一个人后名字变成「2-1-3」，看不出从前往后数还是从后往前数。
test("三排写成「前 2 中 1 后 3」；主人定的「2-1-2（前后错开）」和两排的不变，存着的名字不改写", () => {
  assert.equal(displayFormationName("队形 4 · 2-1-3", 4), "队形 4 · 前 2 中 1 后 3");
  assert.equal(displayFormationName("新队形 0:20 · 3-1-2"), "新队形 0:20 · 前 3 中 1 后 2");
  assert.equal(displayFormationName("队形 4 · 2-1-3 (副本)", 5), "队形 5 · 前 2 中 1 后 3 (副本)");
  assert.equal(displayShapeLabel("1-2-2"), "前 1 中 2 后 2");
  assert.equal(displayShapeLabel("2-1-2（前后错开）"), "2-1-2（前后错开）");
  assert.equal(displayShapeLabel("前 3 后 2"), "前 3 后 2");
  assert.equal(displayShapeLabel("4-3-4-3"), "4-3-4-3", "四排以上写全太长");
  assert.equal(displayFormationName("2-1-3"), "2-1-3", "用户自己起的名字不动");
  setTxLocale("en");
  try {
    assert.equal(displayFormationName("队形 4 · 2-1-3", 4), "Formation 4 · 2 front, 1 middle, 3 back");
    assert.equal(displayShapeLabel("前 2 中 1 后 3"), "2 front, 1 middle, 3 back");
  } finally { setTxLocale("zh"); }
});

// 盲审第九轮 4.7：英文界面里队形名冒出「一排」「V 字形」「方阵」。以前没认全人的队形存的自动名只有形状。
test("只有形状的旧自动名，英文界面也写英文；用户起的名字照旧", () => {
  setTxLocale("en");
  try {
    assert.deepEqual(["一排", "V 字形", "方阵", "斜线", "前 3 后 2", "圆形"].map((name) => displayFormationName(name, 2)),
      ["row", "V shape", "grid", "diagonal", "3 front, 2 back", "circle"]);
    assert.equal(displayFormationName("副歌站位", 2), "副歌站位");
  } finally { setTxLocale("zh"); }
  assert.equal(displayFormationName("方阵", 2), "方阵");
});
