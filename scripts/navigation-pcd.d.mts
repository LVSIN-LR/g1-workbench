export const maxPcdBytes: number;
export function parseMappingPcd(
  bytes: Uint8Array,
  maxPoints?: number,
): {
  totalPoints: number;
  points: [number, number, number][];
};
