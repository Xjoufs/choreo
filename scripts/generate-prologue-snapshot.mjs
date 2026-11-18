// 任务 H-3：关键函数序言快照。
//
// 用法：node scripts/generate-prologue-snapshot.mjs <Mach-O 可执行文件> <输出 json>
//
// 在 Xcode 的 Run Script 阶段调用（链接之后、CodeSign 之前，见 plugins/withIntegritySnapshot.js），
// 从可执行文件的符号表里找到 CRITICAL_SYMBOLS，读每个函数起始 4 字节写入 json。
// 运行时 RuntimeIntegrity.checkPrologues() 读内存中同一函数入口做比对。
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const CRITICAL_SYMBOLS = [
  "_choreo_integrity_is_traced",
  "_choreo_integrity_injection_hits",
  "_choreo_integrity_jailbreak_signals",
  "_choreo_integrity_signature_state",
];
export const PROLOGUE_LENGTH = 4;

const MH_MAGIC_64 = 0xfeedfacf;
const FAT_MAGIC = 0xcafebabe;
const FAT_MAGIC_64 = 0xcafebabf;
const CPU_TYPE_ARM64 = 0x0100000c;
const LC_SEGMENT_64 = 0x19;
const LC_SYMTAB = 0x2;
const N_STAB = 0xe0;
const N_TYPE = 0x0e;
const N_SECT = 0x0e;

/** 从 fat 包里挑出 arm64 切片；thin 文件原样返回。 */
export function selectArm64Slice(buffer) {
  const magic = buffer.readUInt32BE(0);
  if (magic !== FAT_MAGIC && magic !== FAT_MAGIC_64) {
    return buffer;
  }
  const count = buffer.readUInt32BE(4);
  const is64 = magic === FAT_MAGIC_64;
  const entrySize = is64 ? 32 : 20;
  for (let index = 0; index < count; index += 1) {
    const base = 8 + index * entrySize;
    const cpuType = buffer.readUInt32BE(base);
    if (cpuType !== CPU_TYPE_ARM64) continue;
    const offset = is64 ? Number(buffer.readBigUInt64BE(base + 8)) : buffer.readUInt32BE(base + 8);
    const size = is64 ? Number(buffer.readBigUInt64BE(base + 16)) : buffer.readUInt32BE(base + 12);
    return buffer.subarray(offset, offset + size);
  }
  throw new Error("fat binary has no arm64 slice");
}

/** 解析 64 位小端 Mach-O，返回 symbol -> 起始字节的十六进制串。 */
export function readPrologues(fileBuffer, symbols = CRITICAL_SYMBOLS, length = PROLOGUE_LENGTH) {
  const buffer = selectArm64Slice(fileBuffer);
  if (buffer.length < 32 || buffer.readUInt32LE(0) !== MH_MAGIC_64) {
    throw new Error("not a 64-bit little-endian Mach-O");
  }
  const ncmds = buffer.readUInt32LE(16);
  const segments = [];
  let symtab = null;
  let cursor = 32;
  for (let index = 0; index < ncmds; index += 1) {
    const cmd = buffer.readUInt32LE(cursor);
    const cmdsize = buffer.readUInt32LE(cursor + 4);
    if (cmdsize === 0 || cursor + cmdsize > buffer.length) {
      throw new Error(`malformed load command #${index}`);
    }
    if (cmd === LC_SEGMENT_64) {
      segments.push({
        vmaddr: buffer.readBigUInt64LE(cursor + 24),
        vmsize: buffer.readBigUInt64LE(cursor + 32),
        fileoff: buffer.readBigUInt64LE(cursor + 40),
        filesize: buffer.readBigUInt64LE(cursor + 48),
      });
    } else if (cmd === LC_SYMTAB) {
      symtab = {
        symoff: buffer.readUInt32LE(cursor + 8),
        nsyms: buffer.readUInt32LE(cursor + 12),
        stroff: buffer.readUInt32LE(cursor + 16),
        strsize: buffer.readUInt32LE(cursor + 20),
      };
    }
    cursor += cmdsize;
  }
  if (!symtab) {
    throw new Error("no LC_SYMTAB (binary already stripped?)");
  }

  const wanted = new Set(symbols);
  const found = new Map();
  for (let index = 0; index < symtab.nsyms; index += 1) {
    const base = symtab.symoff + index * 16;
    const strx = buffer.readUInt32LE(base);
    const type = buffer.readUInt8(base + 4);
    if ((type & N_STAB) !== 0 || (type & N_TYPE) !== N_SECT) continue;
    if (strx >= symtab.strsize) continue;
    const nameStart = symtab.stroff + strx;
    const nameEnd = buffer.indexOf(0, nameStart);
    const name = buffer.toString("utf8", nameStart, nameEnd);
    if (!wanted.has(name) || found.has(name)) continue;
    const value = buffer.readBigUInt64LE(base + 8);
    const segment = segments.find(
      (candidate) => value >= candidate.vmaddr && value + BigInt(length) <= candidate.vmaddr + candidate.filesize,
    );
    if (!segment) {
      throw new Error(`${name} is not backed by file bytes`);
    }
    const offset = Number(segment.fileoff + (value - segment.vmaddr));
    found.set(name, buffer.subarray(offset, offset + length).toString("hex"));
  }
  return found;
}

export function buildSnapshot(fileBuffer, symbols = CRITICAL_SYMBOLS) {
  const prologues = readPrologues(fileBuffer, symbols);
  const missing = symbols.filter((symbol) => !prologues.has(symbol));
  if (missing.length > 0) {
    throw new Error(`critical symbols not found: ${missing.join(", ")}`);
  }
  return {
    format: 1,
    arch: "arm64",
    length: PROLOGUE_LENGTH,
    functions: symbols.map((symbol) => ({ symbol, bytes: prologues.get(symbol) })),
  };
}

function main() {
  const [binaryPath, outputPath] = process.argv.slice(2);
  if (!binaryPath || !outputPath) {
    console.error("usage: generate-prologue-snapshot.mjs <mach-o executable> <output json>");
    process.exitCode = 2;
    return;
  }
  const snapshot = buildSnapshot(readFileSync(binaryPath));
  writeFileSync(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  for (const fn of snapshot.functions) {
    console.log(`prologue ${fn.symbol} ${fn.bytes}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
