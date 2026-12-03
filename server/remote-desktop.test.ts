import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { createServer } from "rfb2";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteDesktop, remoteDesktopRpc, scaledScreenshotSize } from "./remote-desktop.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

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

function makeGradientFrame(width: number, height: number) {
  const rowBytes = width * 4;
  const pattern = createHash("shake256", { outputLength: rowBytes }).update("retina fixture").digest();
  const data = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < rowBytes; x += 4) {
      for (let channel = 0; channel < 3; channel++) data[row + x + channel] = pattern[x + channel]! + y;
    }
  }
  return data;
}

it("downscales a Retina frame and compresses it to WebP or PNG within the preview limit", async () => {
  const width = 3024;
  const height = 1964;
  const password = "fixture";
  const data = makeGradientFrame(width, height);
  const vnc = createServer({ width, height, password }, (connection) => {
    connection.on("updateRequest", () => connection.sendUpdate([{ type: "pixels", x: 0, y: 0, width, height, data }]));
  });
  await new Promise<void>((resolve) => vnc.listen(0, "127.0.0.1", resolve));
  const { port } = vnc.address() as { port: number };
  const desktop = new RemoteDesktop({ host: "127.0.0.1", port, password });
  try {
    const { png, format, width: capturedWidth, height: capturedHeight } = await desktop.frame(AbortSignal.timeout(15_000), () => {});
    const image = Buffer.from(png, "base64");
    expect(scaledScreenshotSize(width, height)).toEqual({ width: 1600, height: 1039 });
    expect([capturedWidth, capturedHeight]).toEqual([1600, 1039]);
    expect(["webp", "png"]).toContain(format);
    expect(image.length).toBeLessThanOrEqual(8_000_000);
    if (format === "webp") {
      expect(image.toString("ascii", 0, 4)).toBe("RIFF");
      expect(image.toString("ascii", 8, 12)).toBe("WEBP");
    } else {
      const decoded = readPng(image);
      expect([decoded.width, decoded.height]).toEqual([1600, 1039]);
    }
  } finally {
    desktop.stop();
    await new Promise<void>((resolve) => vnc.close(() => resolve()));
  }
}, 30_000);

it("falls back to lossless filtered PNG when WebP encoding is unavailable", async () => {
  vi.stubEnv("OMB_VNC_DISABLE_WEBP", "1");
  const width = 1500;
  const height = 1500;
  const password = "fixture";
  const rowBytes = width * 4;
  const data = makeGradientFrame(width, height);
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
    expect([decoded.width, decoded.height, capturedWidth, capturedHeight]).toEqual([width, height, width, height]);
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
  vi.stubEnv("OMB_VNC_DISABLE_WEBP", "1");
  const width = 1600;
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

it("maps scaled Retina computer-use pointer coordinates back to native VNC coordinates", async () => {
  const width = 3024;
  const height = 1964;
  const password = "fixture";
  const pointer: Array<{ x: number; y: number; buttons: number }> = [];
  const data = Buffer.alloc(width * height * 4, 32);
  const vnc = createServer({ width, height, password }, (connection) => {
    connection.on("updateRequest", () => connection.sendUpdate([{ type: "pixels", x: 0, y: 0, width, height, data }]));
    connection.on("pointer", (event) => pointer.push(event));
  });
  await new Promise<void>((resolve) => vnc.listen(0, "127.0.0.1", resolve));
  const { port } = vnc.address() as { port: number };
  const desktop = new RemoteDesktop({ host: "127.0.0.1", port, password });
  const rpc = (name: string, args: Record<string, unknown> = {}) => remoteDesktopRpc(
    { method: "tools/call", params: { name, arguments: args } },
    { desktop, gate: async () => ({ held: false, helpOpen: false }), active: () => {}, signal: AbortSignal.timeout(15_000) },
  );
  try {
    const size = await rpc("get_screen_size") as { content: Array<{ text?: string }> };
    expect(size.content[0]?.text).toBe("1600 × 1039 pixels");

    const shot = await rpc("screenshot") as { content: Array<{ text?: string; mimeType?: string; data?: string }> };
    expect(shot.content[0]?.text).toBe("1600 × 1039. Coordinates start at the top left.");
    expect(["image/webp", "image/png"]).toContain(shot.content[1]?.mimeType);

    const outOfBounds = await rpc("click", { x: 1600, y: 0 }) as { isError?: boolean };
    expect(outOfBounds.isError).toBe(true);

    const clicked = await rpc("click", { x: 800, y: 520 }) as { isError?: boolean };
    expect(clicked.isError).toBeUndefined();

    const dragged = await rpc("drag", { x: 0, y: 0, to_x: 1599, to_y: 1038 }) as { isError?: boolean };
    expect(dragged.isError).toBeUndefined();

    await expect.poll(() => pointer).toEqual([
      { x: 1512, y: 983, buttons: 1 },
      { x: 1512, y: 983, buttons: 0 },
      { x: 0, y: 0, buttons: 1 },
      { x: 3023, y: 1963, buttons: 1 },
      { x: 3023, y: 1963, buttons: 0 },
    ]);
  } finally {
    desktop.stop();
    await new Promise<void>((resolve) => vnc.close(() => resolve()));
  }
}, 30_000);
