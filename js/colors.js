// Colours of the target line, kept apart from three.js so they can be tested.
//
// Only the part the plant grows during the highlighted day is bright red.
// From there the colour fades smoothly to dark blue: about a third of the
// way after one day, two thirds after three days, nearly blue after a week.

export const LINE_NEAR = '#E82F17';
export const LINE_FAR = '#0B054D';

/** Days it takes for the colour to fade about two thirds of the way to blue. */
export const FADE_DAYS = 2.5;

/**
 * Position of every point along the stem in days (fractional): point i lies
 * on day d when dayEnds[d-1] < i <= dayEnds[d]; the fraction says how far
 * into that day's growth it is.
 */
export function pointDayPositions(count, dayEnds) {
  const out = new Array(count);
  let d = 0;
  for (let i = 0; i < count; i++) {
    while (d < dayEnds.length - 1 && i > dayEnds[d]) d++;
    const start = d === 0 ? 0 : dayEnds[d - 1];
    const end = dayEnds[d];
    out[i] = i <= start ? d : d + Math.min(1, (i - start) / Math.max(1, end - start));
  }
  return out;
}

/** 0 = bright red, 1 = dark blue, for a point at `pos` days when day `day` is highlighted. */
export function fadeAmount(pos, day, fadeDays = FADE_DAYS) {
  const away = pos < day ? day - pos : pos > day + 1 ? pos - day - 1 : 0;
  return 1 - Math.exp(-away / fadeDays);
}

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);

/** RGB (0..1) of every point, for a line with `dayEnds` and highlighted `day`. */
export function lineColors(count, dayEnds, day, near = LINE_NEAR, far = LINE_FAR) {
  const a = hex(near);
  const b = hex(far);
  return pointDayPositions(count, dayEnds).map((pos) => {
    const t = fadeAmount(pos, day);
    return [0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * t);
  });
}
