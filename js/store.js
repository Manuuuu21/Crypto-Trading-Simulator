/**
 * @module store
 * Centralized reactive application state with debounced localStorage persistence.
 * Keeps market runtime state separate from persisted portfolio/preferences so
 * debugging and state inspection remain predictable.
 */
(function (App) {
    'use strict';

    const STORAGE_KEY = 'cryptosim_pro_v2_state';
    let saveTimer = null;

    function createDefaultAccount(startBalance) {
        const bal = startBalance || App.config.DEFAULT_STARTING_BALANCE;
        return {
            startingBalance: bal,
            totalDeposited: bal,
            usdtBalance: bal,
            realizedPnl: 0,
            totalFeesPaid: 0,
            fundingPaid: 0,
            spotHoldings: {},    // { BTCUSDT: { qty, avgEntry } }
            positions: [],       // Futures positions array
            openOrders: [],      // Pending limit / stop-limit orders
            tradeHistory: [],    // Executed trades (most recent first)
            equityHistory: [{ ts: Date.now(), equity: bal }],
            peakEquity: bal,
            maxDrawdownPct: 0
        };
    }

    function createInitialState() {
        return {
            activeSymbol: 'BTCUSDT',
            markets: {}, // Populated by simulation module per symbol
            account: createDefaultAccount(App.config.DEFAULT_STARTING_BALANCE),
            trading: {
                mode: 'futures',         // 'spot' | 'futures'
                marginMode: 'isolated',  // 'isolated' | 'cross'
                side: 'buy',             // 'buy' | 'sell'
                orderType: 'market',     // 'market' | 'limit' | 'stop_limit'
                sizeUnit: 'base',        // 'base' | 'usdt'
                leverage: 20,
                sliderPct: 0,
                reduceOnly: false,
                postOnly: false,
                tpslEnabled: false,
                tpPrice: '',
                slPrice: ''
            },
            chart: {
                timeframe: 5,            // seconds: 1, 5, 15, 60, 300
                chartType: 'candles',    // 'candles' | 'area'
                indicators: {
                    ema9: true,
                    ema21: true,
                    sma50: false,
                    bb: false,
                    vwap: false,
                    rsi: true,
                    macd: false
                },
                activeTool: 'cursor',    // 'cursor' | 'line' | 'hline' | 'fib' | 'rect' | 'measure' | 'text'
                drawingsBySymbol: {}     // { BTCUSDT: [...] }
            },
            sim: {
                running: true,
                speed: 1,
                simTickCount: 0,
                regimeMode: 'auto',      // 'auto' | 'ranging' | 'bull' | 'bear' | 'volatile' | 'accumulation'
                currentRegime: 'ranging',
                volatilityMult: 1.0,
                driftBias: 0.0,          // -1.0 to +1.0 manual macro bias
                fundingCountdown: App.config.FUNDING_INTERVAL_TICKS,
                activeCatalyst: null,
                newsFeed: []
            },
            ui: {
                theme: 'dark',
                secondaryCurrency: 'PHP',
                soundEnabled: true,
                bookTab: 'book',         // 'book' | 'depth' | 'trades'
                dockTab: 'positions',    // 'positions' | 'orders' | 'history' | 'analytics'
                dockCollapsed: false,
                dockHeight: null,
                debugDrawerOpen: false,
                tickSizeBySymbol: {}
            },
            fxRates: {
                PHP: App.config.SECONDARY_CURRENCIES.PHP.defaultRate,
                EUR: App.config.SECONDARY_CURRENCIES.EUR.defaultRate
            }
        };
    }

    const state = createInitialState();

    function loadPersisted() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return false;
            const parsed = JSON.parse(raw);
            if (parsed.activeSymbol && App.config.MARKETS[parsed.activeSymbol]) {
                state.activeSymbol = parsed.activeSymbol;
            }
            if (parsed.account) {
                Object.assign(state.account, parsed.account);
            }
            if (parsed.trading) {
                Object.assign(state.trading, parsed.trading);
            }
            if (parsed.chart) {
                state.chart.timeframe = parsed.chart.timeframe || 5;
                state.chart.chartType = parsed.chart.chartType === 'area' ? 'area' : 'candles';
                if (parsed.chart.indicators) {
                    Object.assign(state.chart.indicators, parsed.chart.indicators);
                }
                if (parsed.chart.drawingsBySymbol) {
                    state.chart.drawingsBySymbol = parsed.chart.drawingsBySymbol;
                }
            }
            if (parsed.ui) {
                Object.assign(state.ui, parsed.ui);
                if (!['positions', 'orders', 'history', 'analytics'].includes(state.ui.dockTab)) {
                    state.ui.dockTab = 'positions';
                }
            }
            App.debug.info('store', 'Restored persisted session from localStorage');
            return true;
        } catch (err) {
            App.debug.warn('store', 'Failed to restore persisted state; using defaults', err);
            return false;
        }
    }

    function scheduleSave() {
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
            try {
                const payload = {
                    activeSymbol: state.activeSymbol,
                    account: {
                        ...state.account,
                        equityHistory: state.account.equityHistory.slice(-240),
                        tradeHistory: state.account.tradeHistory.slice(0, 150)
                    },
                    trading: {
                        mode: state.trading.mode,
                        marginMode: state.trading.marginMode,
                        leverage: state.trading.leverage,
                        sizeUnit: state.trading.sizeUnit
                    },
                    chart: {
                        timeframe: state.chart.timeframe,
                        chartType: state.chart.chartType,
                        indicators: state.chart.indicators,
                        drawingsBySymbol: state.chart.drawingsBySymbol
                    },
                    ui: {
                        theme: state.ui.theme,
                        secondaryCurrency: state.ui.secondaryCurrency,
                        soundEnabled: state.ui.soundEnabled,
                        dockTab: state.ui.dockTab,
                        dockHeight: state.ui.dockHeight,
                        tickSizeBySymbol: state.ui.tickSizeBySymbol
                    }
                };
                localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
            } catch (err) {
                App.debug.warn('store', 'Could not persist to localStorage', err);
            }
        }, 400);
    }

    function resetAccount(newBalance) {
        const bal = Number(newBalance) > 0 ? Number(newBalance) : App.config.DEFAULT_STARTING_BALANCE;
        state.account = createDefaultAccount(bal);
        scheduleSave();
        App.debug.info('store', `Account reset to ${bal} USDT`);
        App.events.emit('account:changed', { reason: 'reset' });
    }

    function depositFunds(amount) {
        const amt = Number(amount);
        if (!Number.isFinite(amt) || amt <= 0) return false;
        state.account.usdtBalance += amt;
        state.account.totalDeposited += amt;
        scheduleSave();
        App.debug.info('store', `Deposited +${amt} USDT`);
        App.events.emit('account:changed', { reason: 'deposit', amount: amt });
        return true;
    }

    function getActiveMarket() {
        return state.markets[state.activeSymbol];
    }

    function getActiveMarketConfig() {
        return App.config.MARKETS[state.activeSymbol];
    }

    function getDrawings(symbol = state.activeSymbol) {
        if (!state.chart.drawingsBySymbol[symbol]) {
            state.chart.drawingsBySymbol[symbol] = [];
        }
        return state.chart.drawingsBySymbol[symbol];
    }

    App.register('store', {
        state,
        loadPersisted,
        scheduleSave,
        resetAccount,
        depositFunds,
        getActiveMarket,
        getActiveMarketConfig,
        getDrawings
    });
})(window.CryptoSim);
