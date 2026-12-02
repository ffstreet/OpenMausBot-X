import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { createServer } from "rfb2";
import { expect, it } from "vitest";
import { RemoteDesktop } from "./remote-desktop.ts";

const readPng = (image: Buffer) => {
  let offset = 8;
  let header: Buffer | undefined;
  const parts: Buffer[] = [];
  while (offset + 8 <= image.length) {
    const length = image.readUInt32BE(offset);
    const type = image.toString("ascii", offset + 4, offset + 8);
    const data = image.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") header = data;
    if (type === "IDAT") parts.push(data);
    offset += 12 + length;
  }
  if (!header) throw new Error("The screenshot is not a PNG.");
  return { width: header.readUInt32BE(0), height: header.readUInt32BE(4), rows: inflateSync(Buffer.concat(parts)) };
};

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

const unfilter = (rows: Buffer, rowBytes: number, height: number) => {
  const pixels = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (rowBytes + 1)]!;
    const line = rows.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    for (let x = 0; x < rowBytes; x++) {
      const raw = line[x]!;
      const left = x >= 4 ? pixels[y * rowBytes + x - 4]! : 0;
      const up = y > 0 ? pixels[(y - 1) * rowBytes + x]! : 0;
      const upLeft = y > 0 && x >= 4 ? pixels[(y - 1) * rowBytes + x - 4]! : 0;
      let value = raw;
      if (filter === 1) value = raw + left;
      else if (filter === 2) value = raw + up;
      else if (filter === 3) value = raw + ((left + up) >> 1);
      else if (filter === 4) value = raw + paeth(left, up, upLeft);
      pixels[y * rowBytes + x] = value & 0xff;
    }
  }
  return pixels;
};

it("captures a Retina frame above the preview limit losslessly at its original resolution", async () => {
  const width = 2300;
  const height = 1600;
  const password = "fixture";
  const rowBytes = width * 4;
  const pattern = createHash("shake256", { outputLength: rowBytes }).update("retina fixture").digest();
  const data = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 4) {
      for (let channel = 0; channel < 3; channel++) data[row + x + channel] = pattern[x + channel]! + y;
    }
  }
  const vnc = createServer({ width, height, password }, (connection) => {
    connection.on("updateRequest", () => connection.sendUpdate([{ type: "pixels", x: 0, y: 0, width, height, data }]));
  });
  await new Promise<void>((resolve) => vnc.listen(0, "127.0.0.1", resolve));
  const { port } = vnc.address() as { port: number };
  const desktop = new RemoteDesktop({ host: "127.0.0.1", port, password });
  try {
    const { png, format, width: capturedWidth, height: capturedHeight } = await desktop.frame(AbortSignal.timeout(15_000), () => {});
    const image = Buffer.from(png, "base64");
    expect(format).toBe("png");
    expect(rowBytes * height).toBeGreaterThan(8_000_000);
    expect(image.length).toBeLessThanOrEqual(8_000_000);
    const decoded = readPng(image);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    expect(capturedWidth).toBe(width);
    expect(capturedHeight).toBe(height);
    const pixels = unfilter(decoded.rows, rowBytes, height);
    const expected = Buffer.alloc(rowBytes * height);
    for (let y = 0; y < height; y++) {
      const row = y * rowBytes;
      for (let x = 0; x < rowBytes; x += 4) {
        expected[row + x] = data[row + x + 2]!;
        expected[row + x + 1] = data[row + x + 1]!;
        expected[row + x + 2] = data[row + x]!;
        expected[row + x + 3] = 255;
      }
    }
    expect(pixels.equals(expected)).toBe(true);
  } finally {
    desktop.stop();
    await new Promise<void>((resolve) => vnc.close(() => resolve()));
  }
}, 30_000);

it("fails with a clear error when the frame stays above the preview limit", async () => {
  const width = 2300;
  const height = 1600;
  const password = "fixture";
  const data = createHash("shake256", { outputLength: width * height * 4 }).update("noise").digest();
  const vnc = createServer({ width, height, password }, (connection) => {
    connection.on("updateRequest", () => connection.sendUpdate([{ type: "pixels", x: 0, y: 0, width, height, data }]));
  });
  await new Promise<void>((resolve) => vnc.listen(0, "127.0.0.1", resolve));
  const { port } = vnc.address() as { port: number };
  const desktop = new RemoteDesktop({ host: "127.0.0.1", port, password });
  try {
    await expect(desktop.frame(AbortSignal.timeout(15_000), () => {})).rejects.toThrow(/too large/i);
  } finally {
    desktop.stop();
    await new Promise<void>((resolve) => vnc.close(() => resolve()));
  }
}, 30_000);
