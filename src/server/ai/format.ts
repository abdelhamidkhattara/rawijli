export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** PHP number_format($n) default: thousands comma, 0 decimals (round half away from zero). */
export function phpNumberFormat(value: number): string {
  const rounded = value >= 0 ? Math.floor(value + 0.5) : Math.ceil(value - 0.5);
  return rounded.toLocaleString("en-US");
}

export function phpFloat(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || value === undefined) return 0;
  const parsed = Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function phpScalarString(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "";
  return JSON.stringify(value ?? null);
}

/** PHP crc32() unsigned 32-bit checksum over UTF-8 bytes. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function phpCrc32(input: string): number {
  const bytes = Buffer.from(input, "utf8");
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
