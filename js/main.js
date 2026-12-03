/**
 * @module main
 * Application bootstrap & orchestrator.
 * Loads persisted state, initializes correlated markets (upgrading with CoinGecko live seeds
 * when reachable), boots Canvas Chart & UI modules, and starts the market simulation loop.
 */
(function (App) {
    'use strict';

    async function bootstrap() {
        App.debug.info('main', `Booting CryptoSim Pro v${App.version}`);

        // 1. Restore saved wallet/preferences
        App.store.loadPersisted();

        // 2. Immediately seed markets with calibrated defaults so UI renders with zero delay
        App.simulation.seedAllMarkets();
        App.orderbook.update(App.store.state.activeSymbol);

        // 3. Initialize Chart & UI Controls
        const chartCanvas = document.getElementById('trading-chart');
        const chartViewport = document.getElementById('canvas-viewport');
        App.chart.init(chartCanvas, chartViewport);
        App.uiControls.init();

        // Sync currency button label
        const curBtn = document.getElementById('btn-currency-cycle');
        if (curBtn) {
            const c = App.store.state.ui.secondaryCurrency;
            curBtn.textContent = c === 'NONE' ? 'USD' : c;
        }

        // 4. Initial full render
        App.uiPanels.renderAll();
        App.chart.render();

        // 5. Subscribe render pipeline to simulation ticks
        App.events.on('sim:tick', () => {
            App.chart.render();
            App.uiPanels.renderAll();
            if (App.store.state.trading.orderType === 'market') {
                const sym = App.store.state.activeSymbol;
                const m = App.store.state.markets[sym];
                const limEl = document.getElementById('input-limit-price');
                if (limEl && m) limEl.value = App.utils.formatPrice(m.price, sym);
            }
            App.uiControls.updateOrderPreview();
        });

        window.addEventListener('resize', () => {
            App.chart.resize();
            if (App.store.state.ui.bookTab === 'depth') App.uiPanels.renderBookPanel();
            if (App.store.state.ui.dockTab === 'analytics') App.uiPanels.renderActiveDockTab();
        });

        // 6. Start live simulation loop
        App.simulation.play();

        // 7. Fetch live CoinGecko seed prices asynchronously (non-blocking)
        const livePrices = await App.simulation.fetchLiveSeedPrices();
        const acc = App.store.state.account;
        const hasActiveExposure = acc.positions.length > 0 ||
            Object.keys(acc.spotHoldings).length > 0 ||
            acc.openOrders.length > 0;
        if (Object.keys(livePrices).length > 0 && !hasActiveExposure) {
            App.simulation.seedAllMarkets(livePrices);
            App.orderbook.update(App.store.state.activeSymbol);
            App.uiPanels.renderAll();
            App.uiControls.syncOrderFormUI();
            App.chart.render();
            App.uiControls.showToast('Synced live CoinGecko market prices', 'buy');
        }

        // Expose quick debugging cheat sheet on window.CryptoSim
        App.help = function () {
            console.table([
                { Command: 'CryptoSim.store.state', Purpose: 'Inspect live reactive app state' },
                { Command: 'CryptoSim.debug.getModules()', Purpose: 'List all loaded modules' },
                { Command: 'CryptoSim.debug.setVerbose(true)', Purpose: 'Stream module logs to DevTools Console' },
                { Command: 'CryptoSim.simulation.triggerScenario("flash_crash")', Purpose: 'Inject a catalyst scenario' },
                { Command: 'CryptoSim.simulation.stepTick()', Purpose: 'Advance simulation by 1 deterministic tick' },
                { Command: 'CryptoSim.trading.getPortfolioSummary()', Purpose: 'Compute live portfolio equity & PnL' },
                { Command: 'CryptoSim.orderbook.getBook("BTCUSDT")', Purpose: 'Inspect live Limit Order Book snapshot' }
            ]);
        };

        App.debug.info('main', 'CryptoSim Pro ready. Run CryptoSim.help() in console for debug helpers.');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bootstrap);
    } else {
        bootstrap();
    }
})(window.CryptoSim);
