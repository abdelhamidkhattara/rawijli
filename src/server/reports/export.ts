import "server-only";

export type CsvCell = string | number | null | undefined;

function csvCell(value: CsvCell) {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(rows: CsvCell[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

function pdfText(value: string) {
  // Helvetica/WinAnsi: keep printable ASCII, fold common typographic characters.
  return value
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E]/g, "?");
}

function pdfEscape(value: string) {
  return pdfText(value).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Minimal, dependency-free PDF 1.4 writer (Helvetica 11pt, A4-ish page, 50 lines per page).
 * Produces a valid document with correct xref offsets for reports and downloads.
 */
export function buildMinimalPdf(title: string, lines: string[]): Uint8Array {
  const linesPerPage = 50;
  const wrapped: string[] = [title, ""];
  for (const line of lines) {
    if (line.length <= 110) {
      wrapped.push(line);
    } else {
      for (let i = 0; i < line.length; i += 110) wrapped.push(line.slice(i, i + 110));
    }
  }
  const pages: string[][] = [];
  for (let i = 0; i < wrapped.length; i += linesPerPage) pages.push(wrapped.slice(i, i + linesPerPage));
  if (pages.length === 0) pages.push([""]);

  const objectCount = 3 + pages.length * 2;
  const objects: string[] = new Array(objectCount + 1).fill("");
  const pageIds = pages.map((_, i) => 4 + i * 2);

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

  pages.forEach((pageLines, index) => {
    const pageId = 4 + index * 2;
    const contentId = pageId + 1;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
    const commands: string[] = ["BT"];
    let y = 800;
    pageLines.forEach((line, lineIndex) => {
      if (lineIndex === 0 && index === 0) commands.push("/F1 15 Tf");
      else if (lineIndex === 1 && index === 0) commands.push("/F1 11 Tf");
      const show = line.length > 0 ? `(${pdfEscape(line)}) Tj` : "";
      commands.push(`1 0 0 1 50 ${y} Tm ${show}`);
      y -= 15;
    });
    commands.push("ET");
    const stream = commands.join("\n");
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = new Array(objectCount + 1).fill(0);
  for (let id = 1; id <= objectCount; id++) {
    offsets[id] = Buffer.byteLength(pdf, "latin1");
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objectCount; id++) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}

function numberFormat(value: number, decimals = 2): string {
  const fixed = (Number.isFinite(value) ? value : 0).toFixed(decimals);
  const [intPart, decPart] = fixed.split(".");
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return decPart !== undefined ? `${withCommas}.${decPart}` : withCommas;
}

function fitText(value: string, maxChars: number): string {
  const folded = pdfText(value);
  if (folded.length <= maxChars) return folded;
  if (maxChars <= 3) return folded.slice(0, Math.max(0, maxChars));
  return folded.slice(0, maxChars - 2).trimEnd() + "..";
}

export interface PerformancePdfInput {
  workspaceName: string;
  dateFrom: string;
  dateTo: string;
  kpis: {
    spend: number;
    revenue: number;
    roas: number;
    ctr: number;
    cpc: number;
    cpm: number;
    impressions: number;
    clicks: number;
    conversions: number;
  };
  previous?: { spend: number; revenue: number; roas: number } | null;
  campaigns: Array<{
    name: string;
    platform: string;
    status: string;
    spend: number;
    revenue: number;
    roas: number;
    ctr: number;
    cpc: number;
    cpm: number;
    impressions: number;
    clicks: number;
    conversions: number;
  }>;
}

/**
 * Renders a real landscape A4 PDF 1.4 performance report mirroring legacy resources/views/reports/performance.blade.php:
 * - Title, workspace name, date range, 5 bordered KPI boxes (Spend, Revenue, ROAS, CTR, Conversions)
 * - Secondary CPC/CPM/Impressions/Clicks line + previous period reference
 * - 12-column bordered table (Campaign, Platform, Status, Spend, Revenue, ROAS, CTR, CPC, CPM, Impr., Clicks, Conv.)
 * - Totals row, repeated headers on multipage reports, honest source footer and page numbers.
 * Uses standard Type1 Helvetica / Helvetica-Bold fonts with exact latin1 byte offsets in xref.
 */
export function buildPerformanceReportPdf(input: PerformancePdfInput): Uint8Array {
  const pageWidth = 842;
  const pageHeight = 595;
  const marginX = 32;
  const tableWidth = pageWidth - marginX * 2; // 778
  const rowHeight = 17;

  // Column widths sum to 778 exactly.
  const colWidths = [214, 50, 62, 62, 62, 44, 46, 52, 52, 52, 52, 30];
  const colSum = colWidths.reduce((a, b) => a + b, 0);
  if (colSum !== tableWidth) throw new Error("PDF column widths must sum to table width");
  const headers = ["Campaign", "Platform", "Status", "Spend", "Revenue", "ROAS", "CTR", "CPC", "CPM", "Impr.", "Clicks", "Conv."];

  const t = input.kpis;
  const totalsRow = {
    name: "Totals",
    platform: "",
    status: "",
    spend: t.spend,
    revenue: t.revenue,
    roas: t.roas,
    ctr: t.ctr,
    cpc: t.cpc,
    cpm: t.cpm,
    impressions: t.impressions,
    clicks: t.clicks,
    conversions: t.conversions,
  };
  const allRows = [...input.campaigns, totalsRow];

  // Paginate rows: page 1 has header block, continuation pages start higher.
  const firstPageCapacity = 21;
  const nextPageCapacity = 27;
  const pageRows: typeof allRows[] = [];
  let cursor = 0;
  while (cursor < allRows.length) {
    const cap = pageRows.length === 0 ? firstPageCapacity : nextPageCapacity;
    pageRows.push(allRows.slice(cursor, cursor + cap));
    cursor += cap;
  }
  if (pageRows.length === 0) pageRows.push([]);

  const streams: string[] = [];

  pageRows.forEach((rows, pageIndex) => {
    const isLast = pageIndex === pageRows.length - 1;
    const c: string[] = [];

    const text = (value: string, x: number, y: number, font: "F1" | "F2" = "F1", size = 8, grey = 0.12) => {
      c.push(`${grey} g`);
      c.push(`BT /${font} ${size} Tf 1 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)} Tm (${pdfEscape(value)}) Tj ET`);
      c.push("0 g");
    };
    const rectFill = (x: number, y: number, w: number, h: number, r: number, g: number, b: number) => {
      c.push(`${r} ${g} ${b} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
      c.push("0 g");
    };
    const strokeRect = (x: number, y: number, w: number, h: number) => {
      c.push(`0.82 G ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
      c.push("0 G");
    };

    let tableTop: number;
    if (pageIndex === 0) {
      text("Rawijli performance report", marginX, 556, "F2", 16, 0.08);
      text(input.workspaceName, marginX, 538, "F1", 10, 0.28);
      text(`${input.dateFrom} to ${input.dateTo}`, marginX, 524, "F1", 9, 0.36);

      const kpiBoxes = [
        { label: "SPEND", value: `$${numberFormat(t.spend)}` },
        { label: "REVENUE", value: `$${numberFormat(t.revenue)}` },
        { label: "ROAS", value: `${Number(t.roas.toFixed(2))}x` },
        { label: "CTR", value: `${Number(t.ctr.toFixed(2))}%` },
        { label: "CONVERSIONS", value: numberFormat(t.conversions, 0) },
      ];
      const gap = 10;
      const boxW = (tableWidth - gap * (kpiBoxes.length - 1)) / kpiBoxes.length;
      kpiBoxes.forEach((box, i) => {
        const x = marginX + i * (boxW + gap);
        strokeRect(x, 472, boxW, 42);
        text(box.label, x + 8, 502, "F1", 7.5, 0.42);
        text(box.value, x + 8, 482, "F2", 12.5, 0.1);
      });

      const subParts = [
        `CPC: $${numberFormat(t.cpc)}`,
        `CPM: $${numberFormat(t.cpm)}`,
        `Impressions: ${numberFormat(t.impressions, 0)}`,
        `Clicks: ${numberFormat(t.clicks, 0)}`,
      ];
      if (input.previous) {
        subParts.push(`Previous period spend: $${numberFormat(input.previous.spend)} / revenue: $${numberFormat(input.previous.revenue)}`);
      }
      text(subParts.join("   ·   "), marginX, 458, "F1", 8, 0.32);
      tableTop = 444;
    } else {
      text(`Rawijli performance report — ${input.workspaceName} (${input.dateFrom} to ${input.dateTo})`, marginX, 556, "F2", 9.5, 0.2);
      tableTop = 538;
    }

    // Header bar
    const headerBottom = tableTop - rowHeight;
    rectFill(marginX, headerBottom, tableWidth, rowHeight, 0.95, 0.96, 0.98);
    strokeRect(marginX, headerBottom, tableWidth, rowHeight);

    let xPos = marginX;
    for (let col = 0; col < headers.length; col++) {
      const w = colWidths[col];
      if (col > 0) {
        c.push(`0.82 G ${xPos.toFixed(2)} ${headerBottom.toFixed(2)} m ${xPos.toFixed(2)} ${tableTop.toFixed(2)} l S`);
      }
      const alignLeft = col <= 2;
      const label = fitText(headers[col], Math.floor(w / 4.2));
      const tx = alignLeft ? xPos + 4 : xPos + w - 4 - label.length * 3.7;
      text(label, Math.max(xPos + 2, tx), headerBottom + 5.5, "F2", 7.2, 0.18);
      xPos += w;
    }

    let currentTop = headerBottom;
    rows.forEach((row, rowIdx) => {
      const rowBottom = currentTop - rowHeight;
      const isTotals = row === totalsRow;
      if (isTotals || rowIdx % 2 === 1) {
        rectFill(marginX, rowBottom, tableWidth, rowHeight, isTotals ? 0.94 : 0.985, isTotals ? 0.95 : 0.99, isTotals ? 0.98 : 1);
      }
      strokeRect(marginX, rowBottom, tableWidth, rowHeight);

      const cells = [
        row.name,
        row.platform,
        row.status,
        `$${numberFormat(row.spend)}`,
        `$${numberFormat(row.revenue)}`,
        `${Number(row.roas.toFixed(2))}x`,
        `${Number(row.ctr.toFixed(2))}%`,
        `$${numberFormat(row.cpc)}`,
        `$${numberFormat(row.cpm)}`,
        numberFormat(row.impressions, 0),
        numberFormat(row.clicks, 0),
        numberFormat(row.conversions, 0),
      ];

      let cx = marginX;
      for (let col = 0; col < cells.length; col++) {
        const w = colWidths[col];
        if (col > 0) {
          c.push(`0.88 G ${cx.toFixed(2)} ${rowBottom.toFixed(2)} m ${cx.toFixed(2)} ${currentTop.toFixed(2)} l S`);
          c.push("0 G");
        }
        const maxChars = Math.max(3, Math.floor((w - 8) / 3.65));
        const val = fitText(cells[col], maxChars);
        const alignLeft = col <= 2;
        const tx = alignLeft ? cx + 4 : Math.max(cx + 2, cx + w - 4 - val.length * 3.45);
        text(val, tx, rowBottom + 5.5, isTotals ? "F2" : "F1", 7.2, 0.14);
        cx += w;
      }
      currentTop = rowBottom;
    });

    if (isLast) {
      text(
        "Metrics originate from workspace metric points and synchronized campaign data.",
        marginX,
        24,
        "F1",
        7,
        0.42,
      );
    }
    text(`Page ${pageIndex + 1} of ${pageRows.length}`, pageWidth - marginX - 52, 24, "F1", 7, 0.42);
    streams.push(c.join("\n"));
  });

  // Objects: 1 Catalog, 2 Pages, 3 Helvetica, 4 Helvetica-Bold, then 2 objects per page (page + content).
  const objectCount = 4 + streams.length * 2;
  const objects = new Array<string>(objectCount + 1).fill("");
  const pageIds = streams.map((_, i) => 5 + i * 2);

  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${streams.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";

  streams.forEach((stream, index) => {
    const pageId = 5 + index * 2;
    const contentId = pageId + 1;
    objects[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets = new Array<number>(objectCount + 1).fill(0);
  for (let id = 1; id <= objectCount; id++) {
    offsets[id] = Buffer.byteLength(pdf, "latin1");
    pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objectCount; id++) {
    pdf += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}
