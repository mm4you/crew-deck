import assert from 'node:assert/strict'
import { officeSun } from '../office-sun.mjs'

// Independent geometric azimuth/elevation in degrees. astronomy-engine 2.1.19,
// Observer(10.78, 106.71, 82), Equator(Body.Sun, date, observer, true, true),
// Horizon(date, observer, eq.ra, eq.dec) without atmospheric refraction.
const samples = {
  '2024-02-29': [[100.468,11.7119],[175.643,71.3837],[254.8823,28.8122],[267.2289,-29.4197]],
  '2026-03-21': [[92.6922,14.6459],[179.4697,79.4537],[264.1532,29.5627],[276.5556,-29.2701]],
  '2026-06-21': [[68.7425,19.0912],[354.6906,77.2836],[290.9638,30.5108],[301.4535,-23.1576]],
  '2026-09-23': [[93.5946,18.2318],[198.4254,78.5682],[264.54,25.8608],[276.8461,-32.9996]],
  '2026-12-21': [[116.7469,11.1244],[183.6337,55.7132],[239.8886,20.2305],[248.9199,-33.6802]],
}
const rad = Math.PI / 180
const results = []
for (const [date, directions] of Object.entries(samples)) {
  for (const [index, [azimuth, elevation]] of directions.entries()) {
    const hour = [7, 12, 16, 20][index]
    const time = date + 'T' + String(hour).padStart(2, '0') + ':00:00+07:00'
    const { east, north, up } = officeSun(Date.parse(time))
    assert.ok(Math.abs(Math.hypot(east, north, up) - 1) < 1e-10, time)
    // Compare directions on the unit sphere to avoid azimuth wrap and zenith singularity.
    const dot = (east * Math.sin(azimuth * rad) + north * Math.cos(azimuth * rad))
      * Math.cos(elevation * rad) + up * Math.sin(elevation * rad)
    const error = Math.acos(Math.min(1, dot)) / rad
    results.push({ time, error })
  }
}
console.log(JSON.stringify(results, null, 2))
for (const { time, error } of results) assert.ok(error < 1, time + ' error ' + error + '°')
