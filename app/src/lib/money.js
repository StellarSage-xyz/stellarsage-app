// USDC has 7 decimals on Stellar. Amounts are handled as integer stroops (BigInt), never as floats.
export function toStroops(amount) {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(String(amount));
  if (!m) throw new Error(`invalid amount: ${amount}`);
  return BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0'));
}

// "0.25", "12.00", "0.0666666": at least two decimals, no trailing zeros after that.
export function formatStroops(stroops) {
  const n = BigInt(stroops ?? 0);
  const frac = (n % 10_000_000n).toString().padStart(7, '0').replace(/0{1,5}$/, '');
  return `${n / 10_000_000n}.${frac}`;
}
