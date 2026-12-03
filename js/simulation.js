/**
 * @module simulation
 * Advanced Multi-Asset Market Simulation Engine:
 * - Markov Regime-Switching dynamics (Ranging, Bull, Bear, High Vol, Accumulation)
 * - GARCH-like volatility clustering + fat-tailed jump diffusion
 * - Cross-asset BTC beta correlation across 6 crypto pairs
 * - True 1-second underlying bar store with lossless multi-timeframe aggregation
 * - Injectable market catalysts (Whale Sweep, Flash Crash, Short Squeeze, etc.)
 * - Perpetual Futures funding rate dynamics & orderflow market impact
 */
(function (App) {
    'use strict';

    const MAX_BASE_BARS = 3600;       // 1 hour of 1s bars per symbol
    const INITIAL_HISTORY_BARS = 900; // 15 minutes of 1s history (180 x 5s candles, 15 x 1m candles)
    const MAX_TAPE_TRADES = 45;

    let loopTimer = null;
    let simClockSec = Math.floor(Date.now() / 1000);
    let regimeTicksRemaining = 60;

    // Markov transition probabilities between market regimes
    const TRANSITION_MATRIX = {
        ranging:      { ranging: 0.40, bull: 0.22, bear: 0.18, volatile: 0.08, accumulation: 0.12 },
        bull:         { ranging: 0.25, bull: 0.45, bear: 0.08, volatile: 0.15, accumulation: 0.07 },
        bear:         { ranging: 0.24, bull: 0.10, bear: 0.40, volatile: 0.16, accumulation: 0.10 },
        volatile:     { ranging: 0.35, bull: 0.22, bear: 0.23, volatile: 0.12, accumulation: 0.08 },
        accumulation: { ranging: 0.22, bull: 0.40, bear: 0.10, volatile: 0.08, accumulation: 0.20 }
    };

    function pickNextRegime(current) {
        const probs = TRANSITION_MATRIX[current] || TRANSITION_MATRIX.ranging;
        const r = Math.random();
        let acc = 0;
        for (const key of Object.keys(probs)) {
            acc += probs[key];
            if (r <= acc) return key;
        }
        return 'ranging';
    }

    function createMarketState(symbol, seedPrice) {
        const cfg = App.config.MARKETS[symbol];
        const price = seedPrice || cfg.defaultPrice;
        return {
            symbol,
            price,
            prevPrice: price,
            markPrice: price,
            indexPrice: price,
            open24h: price,
            high24h: price,
            low24h: price,
            volume24hUsd: cfg.liquidityDepth * (18 + Math.random() * 14),
            fairValue: price,
            localVol: cfg.baseVolatility,
            momentum: 0,
            orderFlowImbalance: 0, // -1 (heavy sell) to +1 (heavy buy)
            fundingRate: 0.0001,
            baseBars: [],          // Array of 1-second OHLCV bars: { ts, open, high, low, close, volume }
            recentTrades: [],      // Live tape entries
            cachedTf: null,
            cachedCandles: []
        };
    }

    function generateSingleBar(market, cfg, regime, btcShock, tsSec, isHistorical) {
        const { randn, clamp } = App.utils;
        const simState = App.store.state.sim;
        const volMult = isHistorical ? 1.0 : simState.volatilityMult;
        const manualBias = isHistorical ? 0.0 : simState.driftBias * 0.0008;

        // Catalyst impulse if active
        let catalystImpulse = 0;
        let catalystVolBoost = 1.0;
        if (!isHistorical && simState.activeCatalyst) {
            const cat = simState.activeCatalyst;
            const applies = cat.symbol === 'ALL' || cat.symbol === market.symbol;
            if (applies) {
                const factor = cat.symbol === market.symbol ? 1.0 : cfg.btcBeta * 0.55;
                catalystImpulse = (cat.impulse / cat.totalDuration) * factor;
                catalystVolBoost = cat.volBoost;
            }
        }

        // GARCH-like volatility clustering update
        const targetVol = cfg.baseVolatility * regime.volMult * volMult * catalystVolBoost;
        market.localVol = market.localVol * 0.91 + targetVol * 0.09;

        // Mean reversion toward slow-moving fairValue
        const devFromFair = (market.fairValue - market.price) / market.price;
        const meanRevTerm = devFromFair * regime.meanRev;

        // Momentum persistence
        const noise = randn();
        let jump = 0;
        if (Math.random() < regime.jumpProb) {
            const jumpDir = Math.random() > 0.48 ? 1 : -1;
            jump = jumpDir * market.localVol * (2.6 + Math.random() * 3.2);
        }

        // Cross-asset BTC coupling for altcoins
        const btcInfluence = market.symbol === 'BTCUSDT'
            ? 0
            : btcShock * cfg.btcBeta * 0.62;

        const idioWeight = market.symbol === 'BTCUSDT' ? 1.0 : 0.78;
        const rawReturn =
            regime.drift +
            manualBias +
            meanRevTerm +
            market.momentum * 0.24 +
            catalystImpulse +
            btcInfluence +
            noise * market.localVol * idioWeight +
            jump;

        // Clamp single-second move to avoid absurd numerical blowup
        const clampedReturn = clamp(rawReturn, -0.045, 0.045);

        // Update volatility shock response
        if (Math.abs(clampedReturn) > market.localVol * 2.0) {
            market.localVol = Math.min(cfg.baseVolatility * 5.0, market.localVol * 1.18);
        }

        const open = market.price;
        const close = Math.max(cfg.defaultPrice * 0.05, open * (1 + clampedReturn));

        // Realistic intrabar high/low wicks
        const wickScale = Math.abs(randn()) * market.localVol * 0.65;
        const upperWick = Math.max(open, close) * (1 + wickScale * (0.4 + Math.random() * 0.9));
        const lowerWick = Math.min(open, close) * Math.max(0.95, 1 - wickScale * (0.4 + Math.random() * 0.9));

        const moveRatio = Math.abs(close - open) / open;
        const baseVolQty = (cfg.liquidityDepth / open) * 0.0022;
        const volume = baseVolQty * (0.45 + Math.random() * 1.15 + (moveRatio / cfg.baseVolatility) * 2.1);

        // Update state
        market.prevPrice = open;
        market.price = close;
        market.markPrice = market.markPrice * 0.72 + close * 0.28;
        market.indexPrice = market.indexPrice * 0.85 + close * 0.15;
        market.fairValue = market.fairValue * 0.992 + close * 0.008;
        market.momentum = clamp(market.momentum * 0.70 + clampedReturn * 0.30, -0.004, 0.004);
        market.orderFlowImbalance = clamp(
            market.orderFlowImbalance * 0.72 + (clampedReturn / Math.max(market.localVol, 0.0001)) * 0.28,
            -1,
            1
        );

        // Funding rate tracks regime + mark/index premium
        const premium = (market.markPrice - market.indexPrice) / market.indexPrice;
        market.fundingRate = clamp(regime.fundingBias + premium * 0.25, -0.0015, 0.0025);

        if (upperWick > market.high24h) market.high24h = upperWick;
        if (lowerWick < market.low24h) market.low24h = lowerWick;
        market.volume24hUsd += volume * close;

        const bar = {
            ts: tsSec * 1000,
            open,
            high: upperWick,
            low: lowerWick,
            close,
            volume
        };

        market.baseBars.push(bar);
        if (market.baseBars.length > MAX_BASE_BARS) {
            market.baseBars.shift();
        }

        // Invalidate candle cache for active timeframe aggregation
        market.cachedTf = null;

        // Record synthetic tape trades when live
        if (!isHistorical) {
            pushTapeTrades(market, cfg, bar);
        }

        return clampedReturn;
    }

    function pushTapeTrades(market, cfg, bar) {
        const count = Math.random() > 0.55 ? 2 : 1;
        const baseSide = bar.close >= bar.open ? 'buy' : 'sell';
        for (let i = 0; i < count; i++) {
            const side = Math.random() < 0.72 ? baseSide : (baseSide === 'buy' ? 'sell' : 'buy');
            const frac = 0.2 + Math.random() * 0.8;
            const tradePrice = bar.low + (bar.high - bar.low) * frac;
            const isWhale = Math.random() < 0.06;
            const qty = (bar.volume / count) * (isWhale ? 3.8 : (0.4 + Math.random() * 1.1));
            market.recentTrades.unshift({
                id: App.utils.uid('tr'),
                ts: bar.ts,
                price: tradePrice,
                qty,
                side,
                isWhale: qty * tradePrice >= cfg.liquidityDepth * 0.015
            });
        }
        if (market.recentTrades.length > MAX_TAPE_TRADES) {
            market.recentTrades.length = MAX_TAPE_TRADES;
        }
    }

    function seedAllMarkets(livePrices = {}) {
        const state = App.store.state;
        const symbols = App.config.MARKET_LIST;
        simClockSec = Math.floor(Date.now() / 1000);
        const startTsSec = simClockSec - INITIAL_HISTORY_BARS;

        // Initialize market objects
        symbols.forEach((sym) => {
            const cfg = App.config.MARKETS[sym];
            const seed = livePrices[sym] || cfg.defaultPrice;
            state.markets[sym] = createMarketState(sym, seed);
        });

        // Generate correlated historical 1s bars, then anchor ending prices to target seeds
        let histRegimeKey = 'ranging';
        let histRegimeCountdown = 90;

        for (let i = 0; i < INITIAL_HISTORY_BARS; i++) {
            histRegimeCountdown--;
            if (histRegimeCountdown <= 0) {
                histRegimeKey = pickNextRegime(histRegimeKey);
                histRegimeCountdown = 60 + Math.floor(Math.random() * 95);
            }
            const regime = App.config.REGIMES[histRegimeKey];
            const ts = startTsSec + i;

            // BTC first so alts follow its beta
            const btcMarket = state.markets.BTCUSDT;
            const btcRet = generateSingleBar(btcMarket, App.config.MARKETS.BTCUSDT, regime, 0, ts, true);

            for (const sym of symbols) {
                if (sym === 'BTCUSDT') continue;
                generateSingleBar(state.markets[sym], App.config.MARKETS[sym], regime, btcRet, ts, true);
            }
        }

        // Re-scale historical path smoothly so current price matches the live/default seed price
        symbols.forEach((sym) => {
            const cfg = App.config.MARKETS[sym];
            const m = state.markets[sym];
            const targetPrice = livePrices[sym] || cfg.defaultPrice;
            const ratio = targetPrice / m.price;

            let hi = -Infinity;
            let lo = Infinity;
            for (const b of m.baseBars) {
                b.open *= ratio;
                b.high *= ratio;
                b.low *= ratio;
                b.close *= ratio;
                if (b.high > hi) hi = b.high;
                if (b.low < lo) lo = b.low;
            }
            m.price = targetPrice;
            m.prevPrice = m.baseBars[m.baseBars.length - 2]?.close || targetPrice;
            m.markPrice = targetPrice;
            m.indexPrice = targetPrice;
            m.fairValue = targetPrice;
            m.open24h = m.baseBars[0]?.open || targetPrice;
            m.high24h = hi;
            m.low24h = lo;
            m.cachedTf = null;

            // Seed initial tape
            for (let k = Math.max(0, m.baseBars.length - 18); k < m.baseBars.length; k++) {
                pushTapeTrades(m, cfg, m.baseBars[k]);
            }
        });

        state.sim.currentRegime = histRegimeKey;
        App.debug.info('simulation', `Seeded ${symbols.length} correlated markets (${INITIAL_HISTORY_BARS} 1s bars each)`);
    }

    /**
     * Losslessly aggregates underlying 1s bars into requested timeframe (1s, 5s, 15s, 1m, 5m).
     */
    function getCandles(symbol, tfSec) {
        const market = App.store.state.markets[symbol];
        if (!market || !market.baseBars.length) return [];
        if (market.cachedTf === tfSec && market.cachedCandles.length > 0) {
            return market.cachedCandles;
        }
        if (tfSec <= 1) {
            market.cachedTf = 1;
            market.cachedCandles = market.baseBars;
            return market.baseBars;
        }

        const bucketMs = tfSec * 1000;
        const aggregated = [];
        let currentBucket = null;
        let currentBar = null;

        for (let i = 0; i < market.baseBars.length; i++) {
            const b = market.baseBars[i];
            const bucket = Math.floor(b.ts / bucketMs) * bucketMs;
            if (bucket !== currentBucket) {
                currentBucket = bucket;
                currentBar = {
                    ts: bucket,
                    open: b.open,
                    high: b.high,
                    low: b.low,
                    close: b.close,
                    volume: b.volume
                };
                aggregated.push(currentBar);
            } else {
                if (b.high > currentBar.high) currentBar.high = b.high;
                if (b.low < currentBar.low) currentBar.low = b.low;
                currentBar.close = b.close;
                currentBar.volume += b.volume;
            }
        }

        market.cachedTf = tfSec;
        market.cachedCandles = aggregated;
        return aggregated;
    }

    function getCandleCountdown(tfSec) {
        if (tfSec <= 1) return 1;
        const rem = tfSec - (simClockSec % tfSec);
        return rem === 0 ? tfSec : rem;
    }

    function stepTick() {
        const t0 = performance.now();
        const state = App.store.state;
        const sim = state.sim;

        simClockSec += 1;
        sim.simTickCount += 1;

        // Markov Regime Switching when in auto mode
        if (sim.regimeMode === 'auto') {
            regimeTicksRemaining--;
            if (regimeTicksRemaining <= 0) {
                const next = pickNextRegime(sim.currentRegime);
                if (next !== sim.currentRegime) {
                    sim.currentRegime = next;
                    App.debug.info('simulation', `Markov regime switched -> ${App.config.REGIMES[next].label}`);
                    App.events.emit('sim:regime', { regime: next });
                }
                regimeTicksRemaining = 40 + Math.floor(Math.random() * 80);
            }
        } else {
            sim.currentRegime = sim.regimeMode;
        }

        // Advance active catalyst countdown
        if (sim.activeCatalyst) {
            sim.activeCatalyst.remaining -= 1;
            if (sim.activeCatalyst.remaining <= 0) {
                sim.activeCatalyst = null;
            }
        }

        const regime = App.config.REGIMES[sim.currentRegime] || App.config.REGIMES.ranging;
        const symbols = App.config.MARKET_LIST;

        // Tick BTC first so altcoins respond to BTC impulse
        const btcRet = generateSingleBar(state.markets.BTCUSDT, App.config.MARKETS.BTCUSDT, regime, 0, simClockSec, false);
        for (const sym of symbols) {
            if (sym === 'BTCUSDT') continue;
            generateSingleBar(state.markets[sym], App.config.MARKETS[sym], regime, btcRet, simClockSec, false);
        }

        // Funding countdown & settlement
        sim.fundingCountdown -= 1;
        if (sim.fundingCountdown <= 0) {
            sim.fundingCountdown = App.config.FUNDING_INTERVAL_TICKS;
            if (App.trading && typeof App.trading.settleFunding === 'function') {
                App.trading.settleFunding();
            }
        }

        // Let trading engine process pending limit/stop orders, TP/SL, and liquidations
        if (App.trading && typeof App.trading.onMarketTick === 'function') {
            App.trading.onMarketTick(simClockSec * 1000);
        }

        // Update order book for active symbol
        if (App.orderbook && typeof App.orderbook.update === 'function') {
            App.orderbook.update(state.activeSymbol);
        }

        App.debug.perf.lastTickMs = performance.now() - t0;
        App.debug.perf.tickCount = sim.simTickCount;

        App.events.emit('sim:tick', {
            tickCount: sim.simTickCount,
            simClockSec,
            activeSymbol: state.activeSymbol
        });
    }

    function applyMarketImpact(symbol, signedNotionalUsd) {
        const market = App.store.state.markets[symbol];
        const cfg = App.config.MARKETS[symbol];
        if (!market || !cfg) return;
        const impactPct = App.utils.clamp((signedNotionalUsd / cfg.liquidityDepth) * 0.035, -0.015, 0.015);
        market.price = Math.max(cfg.defaultPrice * 0.05, market.price * (1 + impactPct));
        market.orderFlowImbalance = App.utils.clamp(market.orderFlowImbalance + Math.sign(signedNotionalUsd) * 0.35, -1, 1);

        const lastBar = market.baseBars[market.baseBars.length - 1];
        if (lastBar) {
            lastBar.close = market.price;
            if (market.price > lastBar.high) lastBar.high = market.price;
            if (market.price < lastBar.low) lastBar.low = market.price;
            lastBar.volume += Math.abs(signedNotionalUsd) / market.price;
            market.cachedTf = null;
        }
    }

    function triggerScenario(scenarioId, targetSymbol = null) {
        const sc = App.config.SCENARIOS[scenarioId];
        if (!sc) return false;
        const sym = targetSymbol || App.store.state.activeSymbol;
        const cfg = App.config.MARKETS[sym];
        const sim = App.store.state.sim;

        sim.activeCatalyst = {
            id: sc.id,
            label: sc.label,
            symbol: sym,
            impulse: sc.impulse,
            totalDuration: sc.duration,
            remaining: sc.duration,
            volBoost: sc.volBoost,
            tone: sc.tone
        };

        const newsItem = {
            id: App.utils.uid('news'),
            ts: Date.now(),
            symbol: sym,
            base: cfg ? cfg.base : 'MKT',
            label: sc.label,
            headline: `[${cfg ? cfg.base : 'ALL'}] ${sc.headline}`,
            tone: sc.tone
        };
        sim.newsFeed.unshift(newsItem);
        if (sim.newsFeed.length > 25) sim.newsFeed.pop();

        App.utils.playSound('alert');
        App.debug.info('simulation', `Catalyst injected: ${sc.label} on ${sym}`);
        App.events.emit('sim:catalyst', newsItem);
        return true;
    }

    function restartLoop() {
        if (loopTimer) {
            clearInterval(loopTimer);
            loopTimer = null;
        }
        const sim = App.store.state.sim;
        if (!sim.running) return;
        const intervalMs = Math.max(80, Math.round(1000 / sim.speed));
        loopTimer = setInterval(stepTick, intervalMs);
    }

    function play() {
        App.store.state.sim.running = true;
        restartLoop();
        App.events.emit('sim:transport', { running: true, speed: App.store.state.sim.speed });
    }

    function pause() {
        App.store.state.sim.running = false;
        restartLoop();
        App.events.emit('sim:transport', { running: false, speed: App.store.state.sim.speed });
    }

    function togglePlay() {
        if (App.store.state.sim.running) pause();
        else play();
    }

    function setSpeed(speed) {
        App.store.state.sim.speed = Number(speed) || 1;
        restartLoop();
        App.debug.info('simulation', `Playback speed set to ${App.store.state.sim.speed}x`);
        App.events.emit('sim:transport', {
            running: App.store.state.sim.running,
            speed: App.store.state.sim.speed
        });
    }

    function setRegimeMode(mode) {
        const sim = App.store.state.sim;
        sim.regimeMode = mode;
        if (mode !== 'auto' && App.config.REGIMES[mode]) {
            sim.currentRegime = mode;
        }
        App.debug.info('simulation', `Regime mode -> ${mode}`);
        App.events.emit('sim:regime', { regime: sim.currentRegime, mode });
    }

    function setVolatilityMult(mult) {
        App.store.state.sim.volatilityMult = App.utils.clamp(Number(mult) || 1, 0.25, 3.0);
        App.events.emit('sim:params');
    }

    function setDriftBias(bias) {
        App.store.state.sim.driftBias = App.utils.clamp(Number(bias) || 0, -1, 1);
        App.events.emit('sim:params');
    }

    async function fetchLiveSeedPrices() {
        const prices = {};
        const ids = App.config.MARKET_LIST.map((s) => App.config.MARKETS[s].coingeckoId).join(',');
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3500);

        try {
            const res = await fetch(
                `https://api.coingecko.com/api/v3/simple/price?ids=${ids},usd-coin&vs_currencies=usd,php,eur`,
                { signal: controller.signal }
            );
            clearTimeout(timeout);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();

            App.config.MARKET_LIST.forEach((sym) => {
                const id = App.config.MARKETS[sym].coingeckoId;
                if (data[id] && data[id].usd) {
                    prices[sym] = data[id].usd;
                }
            });
            if (data['usd-coin']) {
                if (data['usd-coin'].php) App.store.state.fxRates.PHP = data['usd-coin'].php;
                if (data['usd-coin'].eur) App.store.state.fxRates.EUR = data['usd-coin'].eur;
            }
            App.debug.info('simulation', 'Live CoinGecko price seeds loaded', prices);
        } catch (err) {
            clearTimeout(timeout);
            App.debug.warn('simulation', 'CoinGecko unreachable/timed out; using calibrated default seeds');
        }
        return prices;
    }

    App.register('simulation', {
        seedAllMarkets,
        fetchLiveSeedPrices,
        getCandles,
        getCandleCountdown,
        stepTick,
        applyMarketImpact,
        triggerScenario,
        play,
        pause,
        togglePlay,
        setSpeed,
        setRegimeMode,
        setVolatilityMult,
        setDriftBias,
        getSimClockSec: () => simClockSec
    });
})(window.CryptoSim);
