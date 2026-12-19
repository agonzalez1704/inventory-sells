// PNG app icons from each brand's SVG: Android only installs the app (instead
// of a browser shortcut) with 192 and 512 PNGs, and iOS ignores SVG altogether.
// node scripts/iconos-pwa.mjs
import sharp from "sharp";

// fondo: what fills the square; margen: the logo's share of padding.
const MARCAS = {
  ruli: { fondo: "#D61F28", margen: 0 },
  fiable: { fondo: "#ffffff", margen: 0.16 },
};

for (const [id, { fondo, margen }] of Object.entries(MARCAS)) {
  const pinta = async (lado, m, salida) => {
    const logo = Math.round(lado * (1 - 2 * m));
    const svg = await sharp(`public/icono-${id}.svg`, { density: 600 }).resize(logo, logo, { fit: "contain", background: "#0000" }).png().toBuffer();
    await sharp({ create: { width: lado, height: lado, channels: 4, background: fondo } })
      .composite([{ input: svg }]).flatten({ background: fondo }).png({ palette: true }).toFile(salida);
  };
  await pinta(180, margen, `public/icono-${id}-180.png`);
  await pinta(192, margen, `public/icono-${id}-192.png`);
  await pinta(512, margen, `public/icono-${id}-512.png`);
  // Android crops this one to a circle: the logo stays inside the safe 80%.
  await pinta(512, Math.max(margen, 0.12), `public/icono-${id}-maskable.png`);
}
