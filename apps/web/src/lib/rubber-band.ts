/**
 * How far something follows a drag past its edge: almost one to one at first, then stiffer the further it goes,
 * and never more than `dimension`. The curve iOS uses for scrolling past the end of a list, so a drag past the edge
 * says "this is the end" instead of stopping dead (which reads as broken) or sliding freely (which reads as more).
 *
 *   rubberBand(100, 600) ≈ 50, rubberBand(400, 600) ≈ 161, rubberBand(4000, 600) ≈ 471
 */
export function rubberBand(offset: number, dimension: number, constant = 0.55): number {
  if (offset === 0 || dimension <= 0) return 0;
  const distance = Math.abs(offset);
  const band = (1 - 1 / ((distance * constant) / dimension + 1)) * dimension;
  return Math.sign(offset) * band;
}
