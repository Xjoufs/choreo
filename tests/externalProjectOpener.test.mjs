// 设计稿 M-12：只认 .dance 文件，其它链接（例如应用自己的 scheme）不当成要导入的作品。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("only .dance files are treated as works to open", () => {
  const source = readFileSync("src/components/ExternalProjectOpener.tsx", "utf8");
  const helper = readFileSync("src/utils/danceFileUrl.ts", "utf8");
  const body = helper.slice(helper.indexOf("export function isDanceFileUrl"));
  const js = body.replace(/export function isDanceFileUrl\(url: string \| null \| undefined\): url is string/, "function isDanceFileUrl(url)");
  const isDanceFileUrl = new Function(`${js}; return isDanceFileUrl;`)();
  assert.equal(isDanceFileUrl("file:///private/var/mobile/Inbox/队形.dance"), true);
  assert.equal(isDanceFileUrl("file:///x/Work.DANCE?token=1"), true);
  assert.equal(isDanceFileUrl("dance-choreography://editor"), false);
  assert.equal(isDanceFileUrl("file:///x/clip.mp4"), false);
  assert.equal(isDanceFileUrl(null), false);
  assert.match(source, /isAnalysisBusy\(\)[\s\S]*放弃当前分析并打开这个作品？/);
  // 审查 D-03：处理完一个以后接着处理暂存槽里新来的；选了"继续分析"之后同一个文件还能再打开。
  assert.match(source, /finally \{[\s\S]*running = false;[\s\S]*if \(peekPendingOpenUri\(\)\) void consume\(\);/);
  assert.match(source, /\{ last = null; return; \}/);
  const plist = JSON.parse(readFileSync("app.json", "utf8")).expo.ios.infoPlist;
  assert.equal(plist.UTExportedTypeDeclarations[0].UTTypeTagSpecification["public.filename-extension"][0], "dance");
  assert.deepEqual(plist.CFBundleDocumentTypes[0].LSItemContentTypes, ["com.choreostage.dance"]);
  // 审查 C-04：系统给的文件地址不交给 expo-router 当页面路径，免得跳到"找不到页面"。
  const intent = readFileSync("app/+native-intent.ts", "utf8");
  assert.match(intent, /export function redirectSystemPath/);
  assert.match(intent, /isDanceFileUrl\(path\)[\s\S]*setPendingOpenUri\(path\)[\s\S]*return initial \? "\/" : null;/);
});
