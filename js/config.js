/**
 * @module config
 * Static market definitions, trading fee schedules, timeframe presets,
 * Markov market regimes, and injectable catalyst scenarios.
 */
(function (App) {
    'use strict';

    const MARKETS = {
        BTCUSDT: {
            symbol: 'BTCUSDT',
            base: 'BTC',
            quote: 'USDT',
            name: 'Bitcoin',
            coingeckoId: 'bitcoin',
            defaultPrice: 88500.00,
            priceDecimals: 2,
            qtyDecimals: 6,
            tickSizes: [0.5, 1, 5, 10, 50],
            defaultTickSize: 5,
            baseVolatility: 0.0011,     // Per-second baseline sigma
            btcBeta: 1.0,
            liquidityDepth: 2800000,    // USD depth affecting slippage
            maxLeverage: 125,
            color: '#f7931a'
        },
        ETHUSDT: {
            symbol: 'ETHUSDT',
            base: 'ETH',
            quote: 'USDT',
            name: 'Ethereum',
            coingeckoId: 'ethereum',
            defaultPrice: 3180.00,
            priceDecimals: 2,
            qtyDecimals: 5,
            tickSizes: [0.1, 0.5, 1, 5, 10],
            defaultTickSize: 0.5,
            baseVolatility: 0.00145,
            btcBeta: 1.15,
            liquidityDepth: 1600000,
            maxLeverage: 100,
            color: '#627eea'
        },
        SOLUSDT: {
            symbol: 'SOLUSDT',
            base: 'SOL',
            quote: 'USDT',
            name: 'Solana',
            coingeckoId: 'solana',
            defaultPrice: 184.50,
            priceDecimals: 2,
            qtyDecimals: 3,
            tickSizes: [0.05, 0.1, 0.5, 1],
            defaultTickSize: 0.05,
            baseVolatility: 0.0021,
            btcBeta: 1.48,
            liquidityDepth: 950000,
            maxLeverage: 75,
            color: '#14f195'
        },
        BNBUSDT: {
            symbol: 'BNBUSDT',
            base: 'BNB',
            quote: 'USDT',
            name: 'BNB',
            coingeckoId: 'binancecoin',
            defaultPrice: 642.00,
            priceDecimals: 2,
            qtyDecimals: 4,
            tickSizes: [0.1, 0.5, 1, 5],
            defaultTickSize: 0.1,
            baseVolatility: 0.0013,
            btcBeta: 0.95,
            liquidityDepth: 1100000,
            maxLeverage: 75,
            color: '#f3ba2f'
        },
        XRPUSDT: {
            symbol: 'XRPUSDT',
            base: 'XRP',
            quote: 'USDT',
            name: 'XRP',
            coingeckoId: 'ripple',
            defaultPrice: 2.38,
            priceDecimals: 4,
            qtyDecimals: 1,
            tickSizes: [0.0005, 0.001, 0.005, 0.01],
            defaultTickSize: 0.001,
            baseVolatility: 0.0019,
            btcBeta: 1.20,
            liquidityDepth: 850000,
            maxLeverage: 50,
            color: '#00aae4'
        },
        DOGEUSDT: {
            symbol: 'DOGEUSDT',
            base: 'DOGE',
            quote: 'USDT',
            name: 'Dogecoin',
            coingeckoId: 'dogecoin',
            defaultPrice: 0.3150,
            priceDecimals: 5,
            qtyDecimals: 0,
            tickSizes: [0.00005, 0.0001, 0.0005, 0.001],
            defaultTickSize: 0.0001,
            baseVolatility: 0.0026,
            btcBeta: 1.65,
            liquidityDepth: 650000,
            maxLeverage: 50,
            color: '#c2a633'
        }
    };

    const MARKET_LIST = Object.keys(MARKETS);

    const TIMEFRAMES = [
        { label: '1s', seconds: 1 },
        { label: '5s', seconds: 5 },
        { label: '15s', seconds: 15 },
        { label: '1m', seconds: 60 },
        { label: '5m', seconds: 300 }
    ];

    const SPEEDS = [0.5, 1, 2, 5, 10];

    const LEVERAGE_PRESETS = [1, 3, 5, 10, 20, 50, 75, 100, 125];

    const FEES = {
        maker: 0.0002,   // 0.02%
        taker: 0.0005    // 0.05%
    };

    const MAINTENANCE_MARGIN_RATE = 0.005; // 0.5% MMR base

    const DEFAULT_STARTING_BALANCE = 1000.00;
    const FUNDING_INTERVAL_TICKS = 180; // Settle simulated funding every 180 sim-seconds

    const REGIMES = {
        ranging: {
            id: 'ranging',
            label: 'Ranging',
            drift: 0.0,
            volMult: 0.85,
            meanRev: 0.045,
            jumpProb: 0.004,
            color: '#3b82f6',
            fundingBias: 0.00008
        },
        bull: {
            id: 'bull',
            label: 'Bull Trend',
            drift: 0.00038,
            volMult: 1.05,
            meanRev: 0.01,
            jumpProb: 0.008,
            color: '#0ecb81',
            fundingBias: 0.00025
        },
        bear: {
            id: 'bear',
            label: 'Bear Trend',
            drift: -0.00038,
            volMult: 1.15,
            meanRev: 0.01,
            jumpProb: 0.01,
            color: '#f6465d',
            fundingBias: -0.00020
        },
        volatile: {
            id: 'volatile',
            label: 'High Vol',
            drift: 0.0,
            volMult: 2.15,
            meanRev: 0.02,
            jumpProb: 0.025,
            color: '#f3ba2f',
            fundingBias: 0.00012
        },
        accumulation: {
            id: 'accumulation',
            label: 'Accumulation',
            drift: 0.00012,
            volMult: 0.62,
            meanRev: 0.06,
            jumpProb: 0.003,
            color: '#a855f7',
            fundingBias: 0.00005
        }
    };

    const SCENARIOS = {
        whale_buy: {
            id: 'whale_buy',
            label: 'Whale Sweep',
            icon: '▲',
            headline: 'Massive $42M spot market buy swept ask liquidity across exchanges',
            impulse: 0.022,
            duration: 14,
            volBoost: 1.9,
            tone: 'buy'
        },
        whale_sell: {
            id: 'whale_sell',
            label: 'Whale Dump',
            icon: '▼',
            headline: 'Dormant whale wallet offloaded heavy spot inventory into thin bids',
            impulse: -0.024,
            duration: 14,
            volBoost: 2.0,
            tone: 'sell'
        },
        short_squeeze: {
            id: 'short_squeeze',
            label: 'Short Squeeze',
            icon: '⚡',
            headline: 'Cascading short liquidations triggered rapid upside breakout',
            impulse: 0.042,
            duration: 18,
            volBoost: 2.6,
            tone: 'buy'
        },
        flash_crash: {
            id: 'flash_crash',
            label: 'Flash Crash',
            icon: '☄',
            headline: 'Sudden leverage flush triggered cascading long stop-outs',
            impulse: -0.048,
            duration: 16,
            volBoost: 3.0,
            tone: 'sell'
        },
        etf_catalyst: {
            id: 'etf_catalyst',
            label: 'ETF Inflow',
            icon: '★',
            headline: 'Record institutional spot ETF net inflows reported for session',
            impulse: 0.028,
            duration: 28,
            volBoost: 1.5,
            tone: 'buy'
        },
        fud_shock: {
            id: 'fud_shock',
            label: 'Macro FUD',
            icon: '⚠',
            headline: 'Unexpected macro policy headline sparked risk-off crypto selloff',
            impulse: -0.032,
            duration: 24,
            volBoost: 2.2,
            tone: 'sell'
        }
    };

    const SECONDARY_CURRENCIES = {
        PHP: { code: 'PHP', symbol: '₱', defaultRate: 56.5 },
        EUR: { code: 'EUR', symbol: '€', defaultRate: 0.92 },
        NONE: { code: 'NONE', symbol: '', defaultRate: 1 }
    };

    App.register('config', {
        MARKETS,
        MARKET_LIST,
        TIMEFRAMES,
        SPEEDS,
        LEVERAGE_PRESETS,
        FEES,
        MAINTENANCE_MARGIN_RATE,
        DEFAULT_STARTING_BALANCE,
        FUNDING_INTERVAL_TICKS,
        REGIMES,
        SCENARIOS,
        SECONDARY_CURRENCIES
    });
})(window.CryptoSim);
