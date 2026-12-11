import { describe, it, expect } from "vitest";
import { encodeQr, qrByteCapacity, qrToSvg, QR_MAX_VERSION } from "@/lib/qr-code";

const rows = (m: boolean[][]) => m.map((r) => r.map((v) => (v ? "#" : ".")).join(""));

describe("encodeQr", () => {
  it("picks the smallest version that fits (byte mode, level M)", () => {
    expect(qrByteCapacity(1)).toBe(14);
    expect(qrByteCapacity(4)).toBe(62);
    expect(qrByteCapacity(10)).toBe(213);
    expect(encodeQr("x".repeat(14)).version).toBe(1);
    expect(encodeQr("x".repeat(15)).version).toBe(2);
    expect(encodeQr("x".repeat(213)).version).toBe(QR_MAX_VERSION);
    const url = encodeQr("https://www.abcac.org/verify?cert=AZ-CADAC-50403&type=CADAC");
    expect(url.version).toBe(4);
    expect(url.size).toBe(33);
    expect(url.modules).toHaveLength(33);
    expect(url.modules.every((r) => r.length === 33)).toBe(true);
  });

  it("matches the reference symbol for a known payload", () => {
    // Version 1-M symbol for "ABCAC", identical to the node-qrcode output for the
    // same bytes / level, and checked with a QR decoder.
    expect(rows(encodeQr("ABCAC").modules)).toMatchInlineSnapshot(`
      [
        "#######...#...#######",
        "#.....#..###..#.....#",
        "#.###.#.#.###.#.###.#",
        "#.###.#.##..#.#.###.#",
        "#.###.#.#.#.#.#.###.#",
        "#.....#.#.##..#.....#",
        "#######.#.#.#.#######",
        "........#.#..........",
        "#.#####...##..#####..",
        "###....##..####...#..",
        ".#.##.#.....#.##...#.",
        "###..#..#.#####..###.",
        "....#.#.###.#..#..#..",
        "........###.#..#..#..",
        "#######...##.#..##.#.",
        "#.....#.###....#####.",
        "#.###.#.##.#.#..#.##.",
        "#.###.#.########..#..",
        "#.###.#.##..#.##.##..",
        "#.....#..#.####.###..",
        "#######.#.#.#..#..##.",
      ]
    `);
  });

  it("draws the three finder patterns, timing rows and the dark module", () => {
    const qr = encodeQr("https://www.abcac.org/verify?cert=52&type=AADC");
    const n = qr.size;
    const finder = ["#######", "#.....#", "#.###.#", "#.###.#", "#.###.#", "#.....#", "#######"];
    const at = (x0: number, y0: number) =>
      Array.from({ length: 7 }, (_, y) => Array.from({ length: 7 }, (_, x) => (qr.modules[y0 + y][x0 + x] ? "#" : ".")).join(""));
    expect(at(0, 0)).toEqual(finder);
    expect(at(n - 7, 0)).toEqual(finder);
    expect(at(0, n - 7)).toEqual(finder);
    for (let i = 8; i < n - 8; i++) {
      expect(qr.modules[6][i]).toBe(i % 2 === 0);
      expect(qr.modules[i][6]).toBe(i % 2 === 0);
    }
    expect(qr.modules[n - 8][8]).toBe(true);
  });

  it("is deterministic and sensitive to the payload", () => {
    const a = rows(encodeQr("https://www.abcac.org/verify?cert=1001").modules);
    expect(rows(encodeQr("https://www.abcac.org/verify?cert=1001").modules)).toEqual(a);
    expect(rows(encodeQr("https://www.abcac.org/verify?cert=1002").modules)).not.toEqual(a);
  });

  it("rejects empty and over-long payloads", () => {
    expect(() => encodeQr("")).toThrow(RangeError);
    expect(() => encodeQr("x".repeat(214))).toThrow(RangeError);
  });
});

describe("qrToSvg", () => {
  it("renders a self-contained svg with a quiet zone and an escaped title", () => {
    const qr = encodeQr("ABCAC");
    const svg = qrToSvg(qr, { title: 'Verify <A&B> "x"' });
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).toContain('viewBox="0 0 29 29"'); // 21 modules + 4 quiet each side
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/); // no external resource
    expect(svg).toContain("<title>Verify &#60;A&#38;B&#62; &#34;x&#34;</title>");
    const dark = qr.modules.flat().filter(Boolean).length;
    expect(svg.match(/h1v1h-1z/g)).toHaveLength(dark);
  });
});
