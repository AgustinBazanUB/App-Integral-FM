const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;

function cleanText(value) {
  return String(value ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\u0009\u000A\u000D\u0020-\u00FF]/g, "?");
}

function pdfString(value) {
  return cleanText(value).replace(/([\\()])/g, "\\$1").replace(/\r?\n/g, " ");
}

export function money(value) {
  return Number(value || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function ymd(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.valueOf())) return "";
  return [date.getUTCFullYear(), String(date.getUTCMonth() + 1).padStart(2, "0"), String(date.getUTCDate()).padStart(2, "0")].join("-");
}

export function dmy(value) {
  const key = /^\d{8}$/.test(String(value || ""))
    ? `${String(value).slice(0, 4)}-${String(value).slice(4, 6)}-${String(value).slice(6, 8)}`
    : String(value || "");
  const date = key ? new Date(`${key}T12:00:00Z`) : null;
  return date && !Number.isNaN(date.valueOf())
    ? `${String(date.getUTCDate()).padStart(2, "0")}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${date.getUTCFullYear()}`
    : key;
}

// Widths in em, rounded up for the standard PDF Helvetica font.
export function wrap(value, width, size = 9, firstWidth = width) {
  const lines = [];
  let line = "";
  let used = 0;
  const advance = () => {
    lines.push(line.trimEnd());
    line = "";
    used = 0;
  };
  const measure = char => {
    if (" ilIj.,:;!|\u00a0".includes(char)) return 0.34;
    if ("mMW@%".includes(char)) return 1.02;
    if (char === "w") return 0.79;
    if (/[0-9aehknoubdgpq]/.test(char)) return 0.62;
    if (/[cfstrvxyz]/.test(char)) return 0.56;
    return 0.8;
  };
  for (const word of cleanText(value).split(/[ \t\r\n]+/).filter(Boolean)) {
    const wordWidth = Array.from(word).reduce((sum, char) => sum + measure(char) * size, 0);
    if (line && used + 0.32 * size + wordWidth > (lines.length ? width : firstWidth)) advance();
    if (line) {
      line += " ";
      used += 0.32 * size;
    }
    for (const char of word) {
      const delta = measure(char) * size;
      if (used + delta > (lines.length ? width : firstWidth)) advance();
      line += char;
      used += delta;
    }
  }
  if (line) advance();
  return lines.length ? lines : [""];
}

export function commandText(x, y, size, value, bold = false) {
  return `BT /${bold ? "F2" : "F1"} ${size} Tf ${x} ${y} Td (${pdfString(value)}) Tj ET\n`;
}

export function commandLine(x1, y1, x2, y2, width = 0.7) {
  return `${width} w ${x1} ${y1} m ${x2} ${y2} l S\n`;
}

export function commandRect(x, y, width, height, fill = false) {
  return `${x} ${y} ${width} ${height} re ${fill ? "f" : "S"}\n`;
}

function latin1Buffer(value) {
  return Buffer.from(cleanText(value), "latin1");
}

export function assemblePdf(pageStreams, width = PAGE_WIDTH, height = PAGE_HEIGHT) {
  const objects = new Map();
  const pageRefs = pageStreams.map((_, index) => 5 + index * 2);
  objects.set(1, Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "ascii"));
  objects.set(2, Buffer.from(`<< /Type /Pages /Kids [${pageRefs.map((ref) => `${ref} 0 R`).join(" ")}] /Count ${pageRefs.length} >>`, "ascii"));
  objects.set(3, Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>", "ascii"));
  objects.set(4, Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>", "ascii"));

  pageStreams.forEach((stream, index) => {
    const pageObject = 5 + index * 2;
    const contentObject = pageObject + 1;
    const content = latin1Buffer(stream);
    objects.set(pageObject, Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObject} 0 R >>`, "ascii"));
    objects.set(contentObject, Buffer.concat([
      Buffer.from(`<< /Length ${content.length} >>\nstream\n`, "ascii"),
      content,
      Buffer.from("\nendstream", "ascii"),
    ]));
  });

  const maxObject = Math.max(...objects.keys());
  const chunks = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "binary")];
  const offsets = Array(maxObject + 1).fill(0);
  let offset = chunks[0].length;
  for (let id = 1; id <= maxObject; id += 1) {
    const body = objects.get(id);
    if (!body) throw new Error(`Objeto PDF faltante: ${id}`);
    offsets[id] = offset;
    const chunk = Buffer.concat([Buffer.from(`${id} 0 obj\n`, "ascii"), body, Buffer.from("\nendobj\n", "ascii")]);
    chunks.push(chunk);
    offset += chunk.length;
  }
  const xrefOffset = offset;
  let xref = `xref\n0 ${maxObject + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= maxObject; id += 1) xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  xref += `trailer\n<< /Size ${maxObject + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, "ascii"));
  return Buffer.concat(chunks);
}

export function issuerVatLabel(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "responsable_inscripto") return "Responsable Inscripto";
  return String(value || "").replaceAll("_", " ");
}

export function receiverVatLabel(id) {
  return ({
    1: "Responsable Inscripto",
    4: "IVA Sujeto Exento",
    5: "Consumidor Final",
    6: "Responsable Monotributo",
    7: "Sujeto No Categorizado",
    13: "Monotributista Social",
    15: "IVA No Alcanzado",
    16: "Monotributista Trabajador Independiente Promovido",
  })[Number(id)] || `Condición ${id || "-"}`;
}

export function receiverDocumentLabel(type, number) {
  const docType = Number(type || 0);
  const docNumber = String(number || "").replace(/\D/g, "");
  if (docType === 80) return `CUIT · ${docNumber || "-"}`;
  if (docType === 86) return `CUIL · ${docNumber || "-"}`;
  if (docType === 96) return `DNI · ${docNumber || "-"}`;
  if (docType === 99) return "Consumidor Final";
  return `${docType || "Documento"} · ${docNumber || "-"}`;
}

export function drawQr(matrix, qrX, qrY, qrModule) {
  let stream = "0 g\n";
  for (let row = 0; row < matrix.length; row += 1) {
    for (let col = 0; col < matrix[row].length; col += 1) {
      if (!matrix[row][col]) continue;
      const x = qrX + col * qrModule;
      const yy = qrY + (matrix.length - 1 - row) * qrModule;
      stream += `${x.toFixed(2)} ${yy.toFixed(2)} ${qrModule.toFixed(2)} ${qrModule.toFixed(2)} re f\n`;
    }
  }
  return stream;
}
