import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CRITICAL_SYMBOLS,
  buildSnapshot,
  readPrologues,
  selectArm64Slice,
} from "../scripts/generate-prologue-snapshot.mjs";

const VMADDR = 0x100000000n;

/** 合成一个最小的 arm64 MH_EXECUTE：一个覆盖整文件的 __TEXT 段 + LC_SYMTAB。 */
function buildMachO(functions, { extraSymbols = [] } = {}) {
  const headerSize = 32;
  const segmentSize = 72;
  const symtabSize = 24;
  const codeOffset = headerSize + segmentSize + symtabSize;
  const code = Buffer.concat(functions.map((fn) => Buffer.concat([fn.bytes, Buffer.alloc(4)])));
  const allSymbols = [
    ...functions.map((fn, index) => ({ name: fn.name, type: 0x0f, value: VMADDR + BigInt(codeOffset + index * 8) })),
    ...extraSymbols,
  ];
  const names = ["", ...allSymbols.map((symbol) => symbol.name)];
  const strtab = Buffer.from(`${names.join("\0")}\0`, "utf8");
  const symoff = codeOffset + code.length;
  const stroff = symoff + allSymbols.length * 16;
  const total = stroff + strtab.length;

  const file = Buffer.alloc(total);
  file.writeUInt32LE(0xfeedfacf, 0);
  file.writeUInt32LE(0x0100000c, 4);
  file.writeUInt32LE(2, 12);
  file.writeUInt32LE(2, 16);
  file.writeUInt32LE(segmentSize + symtabSize, 20);

  let cursor = headerSize;
  file.writeUInt32LE(0x19, cursor);
  file.writeUInt32LE(segmentSize, cursor + 4);
  file.write("__TEXT", cursor + 8, "latin1");
  file.writeBigUInt64LE(VMADDR, cursor + 24);
  file.writeBigUInt64LE(BigInt(total), cursor + 32);
  file.writeBigUInt64LE(0n, cursor + 40);
  file.writeBigUInt64LE(BigInt(total), cursor + 48);
  cursor += segmentSize;

  file.writeUInt32LE(0x2, cursor);
  file.writeUInt32LE(symtabSize, cursor + 4);
  file.writeUInt32LE(symoff, cursor + 8);
  file.writeUInt32LE(allSymbols.length, cursor + 12);
  file.writeUInt32LE(stroff, cursor + 16);
  file.writeUInt32LE(strtab.length, cursor + 20);

  code.copy(file, codeOffset);
  let strx = 1;
  allSymbols.forEach((symbol, index) => {
    const base = symoff + index * 16;
    file.writeUInt32LE(strx, base);
    file.writeUInt8(symbol.type, base + 4);
    file.writeUInt8(1, base + 5);
    file.writeBigUInt64LE(symbol.value, base + 8);
    strx += Buffer.byteLength(symbol.name) + 1;
  });
  strtab.copy(file, stroff);
  return file;
}

function wrapFat(slice) {
  const header = Buffer.alloc(8 + 20 * 2);
  header.writeUInt32BE(0xcafebabe, 0);
  header.writeUInt32BE(2, 4);
  const armv7Offset = header.length;
  const arm64Offset = armv7Offset + 16;
  header.writeUInt32BE(12, 8);
  header.writeUInt32BE(armv7Offset, 16);
  header.writeUInt32BE(16, 20);
  header.writeUInt32BE(0x0100000c, 28);
  header.writeUInt32BE(arm64Offset, 36);
  header.writeUInt32BE(slice.length, 40);
  return Buffer.concat([header, Buffer.alloc(16, 0xee), slice]);
}

const FUNCTIONS = CRITICAL_SYMBOLS.map((name, index) => ({
  name,
  bytes: Buffer.from([0xfd, 0x7b, 0xbf, 0xa9 + index]),
}));

test("snapshot reads the first 4 bytes of every critical symbol", () => {
  const snapshot = buildSnapshot(buildMachO(FUNCTIONS));
  assert.equal(snapshot.format, 1);
  assert.equal(snapshot.length, 4);
  assert.deepEqual(
    snapshot.functions,
    FUNCTIONS.map((fn) => ({ symbol: fn.name, bytes: fn.bytes.toString("hex") })),
  );
});

test("fat binaries use the arm64 slice", () => {
  const thin = buildMachO(FUNCTIONS);
  assert.deepEqual(selectArm64Slice(wrapFat(thin)), thin);
  assert.deepEqual(buildSnapshot(wrapFat(thin)), buildSnapshot(thin));
});

test("debug (N_STAB) and undefined symbols with the same name are ignored", () => {
  const binary = buildMachO(FUNCTIONS.slice(1), {
    extraSymbols: [
      { name: CRITICAL_SYMBOLS[0], type: 0x24, value: VMADDR },
      { name: CRITICAL_SYMBOLS[0], type: 0x01, value: 0n },
    ],
  });
  assert.equal(readPrologues(binary).has(CRITICAL_SYMBOLS[0]), false);
  assert.throws(() => buildSnapshot(binary), /critical symbols not found: _choreo_integrity_is_traced/);
});

test("non Mach-O input is rejected", () => {
  assert.throws(() => buildSnapshot(Buffer.alloc(64)), /not a 64-bit little-endian Mach-O/);
});
