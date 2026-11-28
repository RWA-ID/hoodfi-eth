import { STOCKS, stockLogo } from "@/lib/stockTokens";

/**
 * A band of Robinhood stock tokens as 3D coins, scrolling under the resolution heading.
 *
 * Pure CSS, no three.js. Each coin is a preserve-3d stack: a front and a back face
 * (the back turned 180° so its logo reads the right way round), plus thin rim discs
 * between them that give it a visible edge as it turns. Coins sway rather than spin
 * flat: at ±40° the rim shows and the logo stays readable. Every coin is offset in
 * phase, so the band never moves in lockstep.
 *
 * The row is rendered twice and translated by exactly -50%, same as the name ticker,
 * so the loop has no seam. Both motions stop under `prefers-reduced-motion`.
 */
const RIM_LAYERS = [-3, -2, -1, 0, 1, 2, 3];

export function StockMarquee() {
  const row = [...STOCKS, ...STOCKS];
  return (
    <div className="sm-band mt-11" aria-label="Robinhood stock tokens that can be sent to a name">
      <div className="sm-head">
        <span className="label" style={{ letterSpacing: "0.18em" }}>
          stock tokens, sent to a name
        </span>
        <span className="label hidden sm:inline" style={{ letterSpacing: "0.18em" }}>
          205 tokens · robinhood chain
        </span>
      </div>
      <div className="sm-track" aria-hidden>
        <div className="sm-row">
          {row.map((t, i) => (
            <div key={`${t.s}-${i}`} className="sm-item">
              <div className="sm-coin" style={{ animationDelay: `${-(i % STOCKS.length) * 0.37}s` }}>
                {RIM_LAYERS.map((z) => (
                  <span key={z} className="sm-rim" style={{ transform: `translateZ(${z}px)` }} />
                ))}
                <span className="sm-face sm-front">
                  <img src={stockLogo(t)} alt="" loading="lazy" decoding="async" />
                </span>
                <span className="sm-face sm-back">
                  <img src={stockLogo(t)} alt="" loading="lazy" decoding="async" />
                </span>
              </div>
              <span className="data sm-tick">{t.s}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
