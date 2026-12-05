# Vol Surface Lab

Implied-volatility surfaces for Bitcoin and Ether options, fitted in the browser from Deribit's live order books.

**Live site: https://novaimario.github.io/vol-surface/**

![The BTC smile for the 25 December expiry: bid–ask ranges with the SVI and eSSVI fits, and the expiry's numbers alongside](docs/hero.png)

The page loads every listed BTC and ETH option from Deribit's public API, about 2,000 contracts. It turns bid and ask prices into implied volatilities and fits a smile to each expiry. Then it checks the quotes and the fits for static arbitrage and turns each smile into a probability distribution for the price at expiry. A GitHub Action saves a snapshot every morning. That builds up the history section, and the page still works when Deribit can't be reached.

## What the page shows

- **Smiles, expiry by expiry.** Each bid–ask range is drawn as implied vol. An SVI curve is fitted to each expiry, and an eSSVI surface is fitted across all expiries at once with static arbitrage ruled out.
- **Implied distributions.** For each expiry: the risk-neutral density, its quantiles, and the chance of finishing above any price you type. A lognormal at the at-the-money vol is drawn alongside for comparison.
- **Term structure.** At-the-money vol, 25-delta risk reversal and butterfly against time to expiry, plus the surface by delta the way traders quote it.
- **Arbitrage checks.** The quotes are checked with no model at all: vertical spreads, slope bounds and butterflies across every pair and triple of strikes, at prices you could trade, before and after taker fees. The fits are checked for butterfly and calendar arbitrage.
- **Implied against realised.** Three years of DVOL, Deribit's 30-day implied vol index, against the volatility that actually followed. The gap between them is the variance risk premium.

## Results from the 5 December 2026 snapshot

| | BTC | ETH |
|---|---:|---:|
| Options listed | 1,246 | 904 |
| Expiries | 12 | 12 |
| 30-day at-the-money vol | 96.8% | 98.9% |
| 30-day 25-delta risk reversal | −21.7 pts | −21.0 pts |
| SVI fit error (vol points) | 0.42 | 0.54 |
| Fitted SVI vols inside the bid–ask | 99% | 100% |
| eSSVI fit error (vol points) | 1.73 | 1.66 |
| Plain SSVI fit error (vol points) | 3.74 | 3.39 |
| Arbitrage you could trade in the quotes | none | none |
| DVOL above the next 30 days' realised vol, last 3 years | 69% of days | 58% of days |
| Average variance risk premium, last 3 years | +5.2 pts | +1.4 pts |

Fit errors are root-mean-square gaps to the mid vols, with each quote weighted by its bid–ask width. Mid prices sometimes break the no-arbitrage rules (90 times for BTC), but never by more than a few ticks. At prices you could actually trade, none of those breaks survive.

## How it works

**Implied vols.** Deribit options are inverse: they are quoted in coin, settle at 08:00 UTC and are priced off each expiry's future with zero interest rates. So the coin price times that future is an undiscounted Black-76 price in dollars. Implied vols come from Newton's method, started from Manaster and Koehler's guess and kept inside a bisection bracket. In-the-money quotes are first turned into their out-of-the-money twin by put–call parity. The normal CDF uses West's continued fraction in the tails and is accurate to about 2e-13 relative. As a check, vols implied from Deribit's own mark prices match its published mark vols to a median of 0.02 vol points.

**SVI, solved exactly in three of its five parameters.** Raw SVI is

  w(k) = a + b(ρ(k − m) + √((k − m)² + σ²)),

where w is total implied variance and k = ln(K/F). For fixed m and σ the model is linear in (a, ρbσ, bσ), following Zeliade's quasi-explicit method. That leaves a three-variable quadratic programme, solved exactly by enumerating active constraint sets and checking the KKT multipliers. Nelder–Mead then searches over m and log σ. The constraints keep b ≥ 0 and |ρ| ≤ 1, and they hold the wing slopes within Roger Lee's bound of 2. Variance is kept positive with four chords under the concave minimum of w, which is less restrictive than Zeliade's a ≥ 0.

**Arbitrage.** A smile has no butterfly arbitrage where Gatheral and Jacquier's g(k) ≥ 0. It has no calendar arbitrage when total variance rises with expiry at every log-moneyness. Both are scanned on the fitted smiles over the strikes the market quotes. The raw quotes are checked separately, as described above.

**eSSVI, with an exact calendar condition.** Separate SVI fits can contradict each other between expiries. So the page also fits extended SSVI (Hendriks and Martini 2019), where each expiry has an at-the-money variance θ, a skew ρ and a curvature ψ:

  2w(k) = θ + ρψk + √(ψ²k² + 2ρψθk + θ²).

Butterflies are ruled out by ψ(1 + |ρ|) < 4 and ψ²(1 + |ρ|) ≤ 4θ. For calendars, it turns out 2w(k) is the support function of an ellipse of (intercept, slope) pairs: the image of the disc (a − 1)² + b² ≤ 1 under (a, b) ↦ (aθ, aρψ + bψ√(1 − ρ²)). A later expiry sits above an earlier one at every k exactly when its ellipse, extended to the left, contains the earlier one. That turns a condition over every strike into two inequalities on the wing slopes plus a check over a bounded range of slopes. The tests confirm it against a brute-force scan on 400 random pairs of slices. Expiries are calibrated in order of maturity, each inside these constraints, so the whole surface is free of static arbitrage by construction.

**Distributions.** With w and its derivatives in closed form, the risk-neutral density of ln(S/F) is g(k)φ(d₋)/√(2πw). The chance of finishing above a strike is N(d₋) − φ(d₋)w′(k)/(2√w), which is Black–Scholes' N(d₂) plus a correction for the skew. Both are tested against finite differences of Black prices (Breeden and Litzenberger).

**Variance risk premium.** Realised vol is √(365/30 · Σr²) over 30 daily log returns of the BTC or ETH perpetual. Each day's DVOL reading is compared with the realised vol over the following 30 days.

## Engineering

- No dependencies and no build step. The browser and the tests share the same plain ES modules.
- 55 tests run with `node --test` in about a second. They cover:
  - prices against reference values and finite differences, and implied-vol round trips;
  - the quadratic programme beating thousands of random feasible points on random problems;
  - SVI, SSVI and eSSVI fits recovering planted parameters;
  - the eSSVI calendar condition against brute force;
  - arbitrage planted in synthetic chains being caught, with and without fees, and real Deribit chains holding none that survives the spread;
  - densities that integrate to one with the forward as their mean.
- The charts are hand-written SVG. Every chart has a crosshair tooltip that also works from the keyboard, and a table view. There are light and dark themes, and the colours are checked for colour-blind separation.
- A GitHub Action runs at 09:20 UTC each day, after Deribit's settlement. It runs the tests, snapshots the books and the DVOL history, commits `data/` and redeploys the site.

## Run it locally

```sh
npm test                  # the test suite
npm run snapshot          # fetch a fresh snapshot into data/
python -m http.server     # then open http://localhost:8000 (ES modules don't load from file://)
```

## Layout

| File | What it does |
|---|---|
| `js/black.js` | Black-76 prices and greeks, the normal CDF and its inverse, implied vol |
| `js/opt.js` | exact small QP, Nelder–Mead, bisection, isotonic regression |
| `js/svi.js` | raw SVI: fitting, derivatives, density, probabilities, delta strikes, butterfly scan |
| `js/ssvi.js`, `js/essvi.js` | SSVI and eSSVI surfaces, the calendar condition and the fitters |
| `js/chain.js` | Deribit book summaries into expiries, forwards and quotes |
| `js/arb.js` | model-free quote checks and calendar scans |
| `js/surface.js` | the whole surface, summary numbers and constant-maturity points |
| `js/history.js` | realised vol and the variance risk premium |
| `js/plot.js`, `js/app.js` | the charts and the page |
| `scripts/snapshot.mjs` | the daily snapshot |

## References

- Gatheral, J. (2004). A parsimonious arbitrage-free implied volatility parameterization with application to the valuation of volatility derivatives. Global Derivatives and Risk Management, Madrid.
- Gatheral, J. and Jacquier, A. (2014). Arbitrage-free SVI volatility surfaces. *Quantitative Finance* 14(1). [arXiv:1204.0646](https://arxiv.org/abs/1204.0646)
- Zeliade Systems (2009). Quasi-explicit calibration of Gatheral's SVI model. Zeliade white paper.
- Hendriks, S. and Martini, C. (2019). The extended SSVI volatility surface. *Journal of Computational Finance* 22(5).
- Lee, R. (2004). The moment formula for implied volatility at extreme strikes. *Mathematical Finance* 14(3).
- Breeden, D. and Litzenberger, R. (1978). Prices of state-contingent claims implicit in option prices. *Journal of Business* 51(4).
- West, G. (2005). Better approximations to cumulative normal functions. *Wilmott Magazine*.
- [Deribit API documentation](https://docs.deribit.com/)

Data comes from Deribit's public API. This is a learning project, not investment advice.
