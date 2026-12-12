// District 1, HCMC. NOAA fractional-year approximation, local civil time UTC+7.
// https://gml.noaa.gov/grad/solcalc/solareqns.PDF
export function officeSun(timestamp) {
  const local = timestamp + 7 * 3600000
  const year = new Date(local).getUTCFullYear()
  const start = Date.UTC(year, 0, 1)
  const duration = Date.UTC(year + 1, 0, 1) - start
  const phase = 2 * Math.PI * (local - start - 43200000) / duration
  const { sin, cos, PI } = Math
  const correction = 229.18 * (0.000075 + 0.001868 * cos(phase) - 0.032077 * sin(phase)
    - 0.014615 * cos(2 * phase) - 0.040849 * sin(2 * phase))
  const declination = 0.006918 - 0.399912 * cos(phase) + 0.070257 * sin(phase)
    - 0.006758 * cos(2 * phase) + 0.000907 * sin(2 * phase)
    - 0.002697 * cos(3 * phase) + 0.00148 * sin(3 * phase)
  const solarMinutes = (local % 86400000) / 60000 + correction + 4 * (106.71 - 105)
  const angle = (solarMinutes / 4 - 180) * PI / 180
  const latitude = 10.78 * PI / 180
  const horizontal = cos(declination) * cos(angle)
  return {
    east: -cos(declination) * sin(angle),
    north: cos(latitude) * sin(declination) - sin(latitude) * horizontal,
    up: sin(latitude) * sin(declination) + cos(latitude) * horizontal,
  }
}
