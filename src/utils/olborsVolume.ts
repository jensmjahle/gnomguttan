const CAN_LITERS = .33;
const MAX_CANS = 6;
export const CAN_OUTLINE = "M7 2h10l1.5 3v14l-1.5 3H7l-1.5-3V5L7 2ZM8 5h8M8 19h8";
const number = (value: number) => value.toLocaleString("nb-NO", { maximumFractionDigits: 1 });

export function volumeIllustration(liters: number) {
  const count = Number.isFinite(liters) ? Math.max(0, liters / CAN_LITERS) : 0;
  const fills = Array.from({ length: Math.min(MAX_CANS, Math.ceil(count - 1e-9)) }, (_, i) => Math.min(1, count - i));
  const overflow = count > MAX_CANS + .05 ? `+${number(count - MAX_CANS)}` : "";
  const equivalent = count === 0 ? "" : count < .05 ? "Mindre enn 0,1 boks à 33 cl" : `Tilsvarer ca. ${number(count)} ${Math.round(count * 10) === 10 ? "boks" : "bokser"} à 33 cl`;
  return { fills, overflow, equivalent };
}
