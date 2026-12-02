import GLColorbar from './GLColorbar'
import { niceTicks, formatTick } from './ticks'

type ColorbarProps = {
  vmin: number
  vmax: number
  label: string
}

// Publication-style vertical colorbar: WebGL viridis gradient + tick marks
// positioned at their true data value, plus a rotated axis label.
export default function Colorbar({ vmin, vmax, label }: ColorbarProps) {
  const ticks = niceTicks(vmin, vmax, 5)

  return (
    <div className="legend">
      <div className="colorbar-box">
        <GLColorbar className="cb-canvas" />
        <div className="cb-ticks">
          {ticks.map((t) => (
            <div
              key={t}
              className="cb-tick"
              style={{ top: `${(1 - (t - vmin) / (vmax - vmin)) * 100}%` }}
            >
              <span className="cb-tick-mark" />
              <span className="cb-tick-label">{formatTick(t)}</span>
            </div>
          ))}
        </div>
      </div>
      <span className="legend-title">{label}</span>
    </div>
  )
}
