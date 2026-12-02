// D3-style "nice" tick values, evenly spaced on a round step.
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) return [min]

  const rawStep = (max - min) / (count - 1)
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)))
  const norm = rawStep / magnitude
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * magnitude

  const niceMin = Math.ceil(min / step) * step
  const ticks: number[] = []
  for (let v = niceMin; v <= max + step * 1e-6; v += step) {
    ticks.push(Math.round(v / step) * step)
  }
  return ticks
}

export function formatTick(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(2)
}
