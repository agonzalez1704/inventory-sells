// A delivery file must bring its cost AND its stock, whatever it calls the cost.
// node --experimental-strip-types scripts/test-import-costo.ts
import assert from "node:assert/strict";
import * as XLSX from "xlsx";
import { parseSpreadsheet } from "../modules/inventory/import/parse-spreadsheet.ts";

for (const costo of ["Costo", "COSTO UNITARIO", "Último costo", "Precio costo", "Costo con IVA"]) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([["Clave", "Descripción", costo, "Precio", "Existencia"], ["A-1", "Balata", 100.5, 180, 4]]),
    "Hoja1",
  );
  const [fila] = await parseSpreadsheet(new File([XLSX.write(wb, { type: "array", bookType: "xlsx" })], "x.xlsx"));
  assert.deepEqual([fila.sku, fila.cost, fila.price, fila.quantity], ["A-1", 100.5, 180, 4], costo);
}
console.log("ok");
