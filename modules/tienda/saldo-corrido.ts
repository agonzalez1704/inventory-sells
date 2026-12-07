// The statement's running balance, walked BACKWARDS from what is owed today.
// Events come newest first; each line shows the debt right after it happened.
// Anchoring on today's debt keeps the top line true even when old history is
// cut off (a forward sum from a truncated start would drift).
export function conSaldo<T extends { monto_cents: number }>(eventos: T[], deudaHoy: number): (T & { saldo_cents: number })[] {
  let saldo = deudaHoy;
  return eventos.map((e) => {
    const m = { ...e, saldo_cents: saldo };
    saldo -= e.monto_cents;
    return m;
  });
}
