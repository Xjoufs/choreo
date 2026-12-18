// 派活单 E · M 线：逐段比两个评测目录（json 去掉耗时字段 summary.pipelineMs / summary.osnet.ms，.dance 去掉 processedAt）。
// 用法：node tools/pose-eval/models_samecheck.cjs <dirA> <dirB>
const fs = require("fs"), path = require("path");
const [A, B] = process.argv.slice(2);
const files = [];
const walk = (d, r = "") => { for (const n of fs.readdirSync(path.join(d, r))) { const p = path.join(r, n); if (fs.statSync(path.join(d, p)).isDirectory()) walk(d, p); else if ((n.endsWith(".json") && n !== "summary.json") || n.endsWith(".dance")) files.push(p); } };
walk(A);
let diff = 0, missing = 0;
const firstDiff = (a, b, p = "") => {
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return a === b ? null : `${p}: ${JSON.stringify(a)?.slice(0, 60)} ≠ ${JSON.stringify(b)?.slice(0, 60)}`;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) { const r = firstDiff(a[k], b[k], `${p}.${k}`); if (r) return r; }
  return null;
};
for (const f of files) {
  if (!fs.existsSync(path.join(B, f))) { missing++; console.log("MISSING", f); continue; }
  let a = fs.readFileSync(path.join(A, f), "utf8"), b = fs.readFileSync(path.join(B, f), "utf8");
  if (f.endsWith(".dance")) { const re = /"processedAt":"[^"]*"/g; a = a.replace(re, ""); b = b.replace(re, ""); if (a !== b) { diff++; console.log("DIFF", f); } continue; }
  const s = (t) => { const j = JSON.parse(t); if (j.summary) { delete j.summary.pipelineMs; if (j.summary.osnet) delete j.summary.osnet.ms; } return j; };
  const ja = s(a), jb = s(b);
  if (JSON.stringify(ja) !== JSON.stringify(jb)) { diff++; console.log("DIFF", f, firstDiff(ja, jb)); }
}
console.log(`${files.length} files, ${diff} differ, ${missing} missing`);
