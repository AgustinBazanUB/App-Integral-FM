import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Convert the bundled Flor Mía artwork once per instance. This asset uses only
// absolute move, line, cubic and close commands, with optional translations.
let cached;
function artwork() {
  if (cached) return cached;
  const svg = readFileSync(resolve("public/images/flor-mia/logo-flor-mia.svg"), "utf8");
  const commands = [];
  for (const [, path, attrs] of svg.matchAll(/<path d="([^"]+)"([^>]*)\/>/g)) {
    const offset = attrs.match(/transform="matrix\(1 0 0 1 ([-.\d]+) ([-.\d]+)\)"/);
    if (offset) commands.push(`q 1 0 0 1 ${offset[1]} ${offset[2]} cm`);
    for (const [, op, args] of path.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
      commands.push(op === "Z" ? "h" : args.trim() + " " + op.toLowerCase());
    }
    commands.push(offset ? "f Q" : "f");
  }
  if (!commands.length) throw new Error("Logo de factura sin trazados.");
  cached = commands.join("\n");
  return cached;
}

export function invoiceLogo(x = 499, top = 797, width = 51) {
  const scale = width / 222.66;
  const height = Math.ceil(247.251 * scale);
  return [
    `q 0 g ${x} ${top - height} ${width} ${height} re W n`,
    // Invert the outer SVG transform and position the viewBox in PDF coordinates.
    `${scale} 0 0 ${scale} ${x - 195.308 * scale} ${top - (518.764 - 84.805) * scale} cm`,
    artwork(), "Q", "",
  ].join("\n");
}
