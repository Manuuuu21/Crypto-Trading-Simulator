/**
 * @module uiControls
 * Wires all user interactions (Binance Futures/Spot style):
 * - Top Navigation shortcuts (Spot, Futures, Markets, Wallet/Deposit, Portfolio)
 * - Market Switcher dropdown with live search & tabs
 * - Order Book view modes (Bids+Asks / Bids Only / Asks Only)
 * - Order Execution Form (Spot single CTA / Futures dual Buy-Long & Sell-Short CTAs,
 *   Binance diamond allocation slider, Margin/Leverage, Size Unit, TP/SL, Live Preview)
 * - Chart Toolbar (Timeframes, Chart Styles, Indicators, Drawing Rail, Zoom)
 * - Modals (Leverage Picker with +/- stepper, Edit TP/SL, Wallet Deposit/Reset, Chart Text Annotation)
 * - Toast Notifications, Breaking News Flash Banner, Dock Resizer, Keyboard Shortcuts
 */
(function (App) {
    'use strict';

    let newsBannerTimer = null;
    let editingPosId = null;

    function init() {
        applyTheme();
        syncOrderFormUI();
        syncChartToolbarUI();
        bindGlobalClicks();
        bindOrderFormEvents();
        bindChartToolbarEvents();
        bindModals();
        bindDockResizer();
        bindKeyboardShortcuts();

        // Listen to system events for alerts & news flashes
        App.events.on('notification', ({ text, tone }) => showToast(text, tone));
        App.events.on('sim:catalyst', (newsItem) => showNewsBanner(newsItem));
        App.events.on('chart:openTextModal', () => openModal('modal-text'));
        App.events.on('chart:tool', () => syncChartToolbarUI());
        App.events.on('debug:log', () => {
            if (App.store.state.ui.debugDrawerOpen) App.uiPanels.renderDebugDrawer();
        });

        App.debug.info('uiControls', 'All terminal controls & hotkeys bound');
    }

    function showToast(message, tone = 'accent') {
        const stack = document.getElementById('toast-stack');
        if (!stack) return;
        const item = document.createElement('div');
        item.className = `toast-item ${tone}`;
        const dotCol = tone === 'buy' ? 'var(--buy)' : (tone === 'sell' ? 'var(--sell)' : (tone === 'info' ? 'var(--info)' : 'var(--accent)'));
        item.innerHTML = `
            <span class="w-2 h-2 rounded-full mt-1.5 shrink-0" style="background:${dotCol}"></span>
            <span class="text-[11px] font-semibold text-main leading-snug">${message}</span>
        `;
        stack.appendChild(item);
        setTimeout(() => {
            item.style.opacity = '0';
            item.style.transition = 'opacity 0.25s';
            setTimeout(() => item.remove(), 260);
        }, 4200);
    }

    function showNewsBanner(newsItem) {
        const bar = document.getElementById('chart-news-banner');
        if (!bar) return;
        const isBuy = newsItem.tone === 'buy';
        bar.style.background = isBuy ? 'rgba(14, 203, 129, 0.16)' : 'rgba(246, 70, 93, 0.18)';
        bar.style.border = `1px solid ${isBuy ? 'rgba(14, 203, 129, 0.45)' : 'rgba(246, 70, 93, 0.45)'}`;
        bar.style.color = 'var(--text-main)';
        bar.innerHTML = `
            <span class="side-badge ${isBuy ? 'long' : 'short'}">${newsItem.label}</span>
            <span class="truncate">${newsItem.headline}</span>
        `;
        bar.classList.add('visible');
        if (newsBannerTimer) clearTimeout(newsBannerTimer);
        newsBannerTimer = setTimeout(() => bar.classList.remove('visible'), 6500);
    }

    function applyTheme() {
        const isLight = App.store.state.ui.theme === 'light';
        document.body.classList.toggle('light-mode', isLight);
        document.getElementById('icon-sun')?.classList.toggle('hidden', !isLight);
        document.getElementById('icon-moon')?.classList.toggle('hidden', isLight);
    }

    function toggleTheme() {
        App.store.state.ui.theme = App.store.state.ui.theme === 'dark' ? 'light' : 'dark';
        applyTheme();
        App.store.scheduleSave();
        App.chart.render();
        App.uiPanels.renderBookPanel();
    }

    function switchTradingMode(mode) {
        if (mode !== 'spot' && mode !== 'futures') return;
        App.store.state.trading.mode = mode;
        App.store.state.trading.sliderPct = 0;
        const sizeInput = document.getElementById('input-order-size');
        if (sizeInput) sizeInput.value = '';
        App.store.scheduleSave();
        syncOrderFormUI();
        App.uiPanels.renderHeaderAndMarkets();
        App.uiPanels.renderStatusBar();
    }

    function openDockTab(tabName) {
        App.store.state.ui.dockTab = tabName;
        const dock = document.getElementById('bottom-dock');
        if (App.store.state.ui.dockCollapsed || (dock && dock.getBoundingClientRect().height < 80)) {
            App.store.state.ui.dockCollapsed = false;
            if (dock) {
                dock.classList.remove('collapsed');
                if (dock.getBoundingClientRect().height < 80) {
                    dock.style.height = '120px';
                    App.store.state.ui.dockHeight = 120;
                }
            }
            setTimeout(() => App.chart.resize(), 40);
        }
        App.store.scheduleSave();
        App.uiPanels.renderActiveDockTab();
    }

    function selectSymbol(symbol) {
        if (!App.config.MARKETS[symbol]) return;
        App.store.state.activeSymbol = symbol;
        const maxLev = App.config.MARKETS[symbol].maxLeverage;
        if (App.store.state.trading.leverage > maxLev) {
            App.store.state.trading.leverage = maxLev;
        }
        App.store.state.trading.sliderPct = 0;
        const sizeInput = document.getElementById('input-order-size');
        if (sizeInput) sizeInput.value = '';
        const limitInput = document.getElementById('input-limit-price');
        if (limitInput) {
            const m = App.store.state.markets[symbol];
            limitInput.value = m ? m.price.toFixed(App.config.MARKETS[symbol].priceDecimals) : '';
        }

        document.getElementById('pair-dropdown')?.classList.remove('open');
        const searchEl = document.getElementById('pair-search');
        if (searchEl) searchEl.value = '';

        App.orderbook.update(symbol);
        App.store.scheduleSave();
        syncOrderFormUI();
        App.uiPanels.renderAll();
        App.chart.resetView();
        App.debug.info('uiControls', `Switched active market -> ${symbol}`);
    }

    function syncSliderVisual(pct) {
        const clamped = App.utils.clamp(Number(pct) || 0, 0, 100);
        const wrap = document.getElementById('order-slider-wrap');
        const tip = document.getElementById('order-slider-tip');
        const slider = document.getElementById('order-pct-slider');
        if (wrap) wrap.style.setProperty('--p', (clamped / 100).toFixed(4));
        if (tip) tip.textContent = `${Math.round(clamped)}%`;
        if (slider && document.activeElement !== slider) slider.value = clamped;
        document.querySelectorAll('#order-slider-wrap .bn-mark').forEach((m) => {
            const markVal = Number(m.dataset.mark);
            m.classList.toggle('active', clamped > 0 && markVal <= clamped);
        });
    }

    function syncOrderFormUI() {
        const state = App.store.state;
        const tr = state.trading;
        const sym = state.activeSymbol;
        const cfg = App.config.MARKETS[sym];
        const market = state.markets[sym];
        const acc = state.account;
        const isFutures = tr.mode === 'futures';

        // Mode toggle (Spot / USDⓈ-M Futures) + top nav sync
        document.getElementById('btn-mode-spot')?.classList.toggle('active', !isFutures);
        document.getElementById('btn-mode-futures')?.classList.toggle('active', isFutures);
        document.getElementById('nav-spot')?.classList.toggle('active', !isFutures);
        document.getElementById('nav-futures')?.classList.toggle('active', isFutures);

        document.getElementById('futures-controls-row')?.classList.toggle('hidden', !isFutures);
        document.getElementById('futures-flags-row')?.classList.toggle('hidden', !isFutures);
        document.getElementById('tpsl-section')?.classList.toggle('hidden', !isFutures);
        document.getElementById('futures-submit-row')?.classList.toggle('hidden', !isFutures);

        document.getElementById('spot-side-tabs')?.classList.toggle('hidden', isFutures);
        document.getElementById('spot-submit-row')?.classList.toggle('hidden', isFutures);

        // Margin mode & Leverage button text
        const marginBtn = document.getElementById('btn-margin-mode');
        if (marginBtn) marginBtn.textContent = tr.marginMode === 'cross' ? 'Cross' : 'Isolated';
        const levBtn = document.getElementById('btn-open-leverage');
        if (levBtn) levBtn.textContent = `${tr.leverage}x`;

        // Spot side tabs (Buy / Sell)
        const buyBtn = document.getElementById('tab-side-buy');
        const sellBtn = document.getElementById('tab-side-sell');
        if (buyBtn) {
            buyBtn.textContent = 'Buy';
            buyBtn.className = `side-btn ${tr.side === 'buy' ? 'buy-active' : ''}`;
        }
        if (sellBtn) {
            sellBtn.textContent = 'Sell';
            sellBtn.className = `side-btn ${tr.side === 'sell' ? 'sell-active' : ''}`;
        }

        // Order type tabs
        document.querySelectorAll('[data-order-type]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.orderType === tr.orderType);
        });
        document.getElementById('box-trigger-price')?.classList.toggle('hidden', tr.orderType !== 'stop_limit');

        const limitBox = document.getElementById('box-limit-price');
        const limitInput = document.getElementById('input-limit-price');
        if (limitBox && limitInput) {
            const isMarket = tr.orderType === 'market';
            limitBox.classList.toggle('disabled', isMarket);
            limitInput.disabled = isMarket;
            if (isMarket && market) {
                limitInput.value = App.utils.formatPrice(market.price, sym);
            }
        }

        // Available balance display
        const availLbl = document.getElementById('order-avbl-val');
        if (availLbl) {
            if (!isFutures && tr.side === 'sell') {
                const h = acc.spotHoldings[sym];
                availLbl.textContent = `${App.utils.formatQty(h ? h.qty : 0, sym)} ${cfg.base}`;
            } else {
                availLbl.textContent = `${App.utils.formatNum(acc.usdtBalance)} USDT`;
            }
        }

        // Size unit button
        const unitBtn = document.getElementById('btn-size-unit');
        if (unitBtn) {
            const unitText = tr.sizeUnit === 'base' ? cfg.base : 'USDT';
            const span = unitBtn.querySelector('span');
            if (span) span.textContent = unitText;
            else unitBtn.textContent = unitText;
        }

        // Binance diamond slider sync
        syncSliderVisual(tr.sliderPct);

        // TP/SL inputs visibility
        const tpslChk = document.getElementById('chk-tpsl');
        if (tpslChk) tpslChk.checked = tr.tpslEnabled;
        document.getElementById('tpsl-inputs')?.classList.toggle('hidden', !tr.tpslEnabled);

        // Flags
        const roChk = document.getElementById('chk-reduce-only');
        const poChk = document.getElementById('chk-post-only');
        if (roChk) roChk.checked = tr.reduceOnly;
        if (poChk) poChk.checked = tr.postOnly;

        // Spot primary CTA button
        const cta = document.getElementById('btn-submit-order');
        if (cta) {
            cta.className = `btn-execute ${tr.side === 'buy' ? 'buy' : 'sell'}`;
            cta.textContent = `${tr.side === 'buy' ? 'Buy' : 'Sell'} ${cfg.base}`;
        }

        updateOrderPreview();
    }

    function getOrderQtyFromInput() {
        const state = App.store.state;
        const tr = state.trading;
        const sym = state.activeSymbol;
        const market = state.markets[sym];
        const rawVal = App.utils.parseNumericInput(document.getElementById('input-order-size')?.value);
        if (!Number.isFinite(rawVal) || rawVal <= 0) return 0;

        const refPrice = tr.orderType === 'market'
            ? (market ? market.price : 0)
            : (App.utils.parseNumericInput(document.getElementById('input-limit-price')?.value) || (market ? market.price : 0));

        if (tr.sizeUnit === 'usdt') {
            return refPrice > 0 ? rawVal / refPrice : 0;
        }
        return rawVal;
    }

    function applySliderPercent(pct) {
        const state = App.store.state;
        const tr = state.trading;
        const sym = state.activeSymbol;
        const cfg = App.config.MARKETS[sym];
        const acc = state.account;
        const market = state.markets[sym];
        if (!market) return;

        tr.sliderPct = pct;
        syncSliderVisual(pct);

        const input = document.getElementById('input-order-size');
        if (!input) return;

        if (pct <= 0) {
            input.value = '';
            updateOrderPreview();
            return;
        }

        const refPrice = tr.orderType === 'market'
            ? market.price
            : (App.utils.parseNumericInput(document.getElementById('input-limit-price')?.value) || market.price);

        const feeRate = tr.orderType === 'market' ? App.config.FEES.taker : App.config.FEES.maker;
        const frac = pct / 100;
        const safety = pct === 100 ? 0.994 : 1.0;

        let maxQty = 0;
        if (tr.mode === 'spot') {
            if (tr.side === 'buy') {
                const spendable = acc.usdtBalance * frac * safety / (1 + feeRate);
                maxQty = refPrice > 0 ? spendable / refPrice : 0;
            } else {
                const h = acc.spotHoldings[sym];
                maxQty = (h ? h.qty : 0) * frac;
            }
        } else {
            const availMargin = acc.usdtBalance * frac * safety;
            const notional = availMargin / ((1 / tr.leverage) + feeRate);
            maxQty = refPrice > 0 ? notional / refPrice : 0;
        }

        if (tr.sizeUnit === 'usdt') {
            input.value = (maxQty * refPrice).toFixed(2);
        } else {
            input.value = maxQty.toFixed(cfg.qtyDecimals);
        }

        updateOrderPreview();
    }

    function updateOrderPreview() {
        const state = App.store.state;
        const tr = state.trading;
        const sym = state.activeSymbol;
        const cfg = App.config.MARKETS[sym];
        const acc = state.account;
        const market = state.markets[sym];
        const qty = getOrderQtyFromInput();
        const limitPrice = App.utils.parseNumericInput(document.getElementById('input-limit-price')?.value);

        const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

        if (tr.mode === 'futures') {
            const baseParams = {
                symbol: sym,
                mode: 'futures',
                orderType: tr.orderType,
                marginMode: tr.marginMode,
                leverage: tr.leverage,
                qty,
                limitPrice
            };
            const longPrev = App.trading.previewOrder({ ...baseParams, side: 'buy' });
            const shortPrev = App.trading.previewOrder({ ...baseParams, side: 'sell' });

            const refPrice = tr.orderType === 'market'
                ? (market ? market.price : 0)
                : (limitPrice || (market ? market.price : 0));
            const feeRate = tr.orderType === 'market' ? App.config.FEES.taker : App.config.FEES.maker;
            const maxNotional = acc.usdtBalance * 0.994 / ((1 / tr.leverage) + feeRate);
            const maxQty = refPrice > 0 ? maxNotional / refPrice : 0;
            const maxStr = tr.sizeUnit === 'usdt'
                ? `${App.utils.formatNum(maxNotional)} USDT`
                : `${App.utils.formatQty(maxQty, sym)} ${cfg.base}`;

            setTxt('prev-long-liq', longPrev.estLiqPrice > 0 ? `${App.utils.formatPrice(longPrev.estLiqPrice, sym)}` : '--');
            setTxt('prev-long-cost', `${App.utils.formatNum(longPrev.totalRequiredUsdt)} USDT`);
            setTxt('prev-long-max', maxStr);

            setTxt('prev-short-liq', shortPrev.estLiqPrice > 0 ? `${App.utils.formatPrice(shortPrev.estLiqPrice, sym)}` : '--');
            setTxt('prev-short-cost', `${App.utils.formatNum(shortPrev.totalRequiredUsdt)} USDT`);
            setTxt('prev-short-max', maxStr);

            setTxt('prev-notional', `${App.utils.formatNum(longPrev.notional)} USDT`);
            setTxt('prev-margin', `${App.utils.formatNum(longPrev.marginRequired)} USDT`);
            setTxt('prev-fee', `${App.utils.formatNum(longPrev.estFee, 3)} USDT (${(longPrev.feeRate * 100).toFixed(2)}%)`);
            setTxt('prev-slippage', `${longPrev.slippagePct.toFixed(3)}%`);
        } else {
            const preview = App.trading.previewOrder({
                symbol: sym,
                mode: 'spot',
                side: tr.side,
                orderType: tr.orderType,
                marginMode: tr.marginMode,
                leverage: 1,
                qty,
                limitPrice
            });

            setTxt('prev-notional', `${App.utils.formatNum(preview.notional)} USDT`);
            setTxt('prev-margin', `${App.utils.formatNum(preview.marginRequired)} USDT`);
            setTxt('prev-fee', `${App.utils.formatNum(preview.estFee, 3)} USDT (${(preview.feeRate * 100).toFixed(2)}%)`);
            setTxt('prev-slippage', `${preview.slippagePct.toFixed(3)}%`);
        }
    }

    function submitOrder(sideOverride) {
        const state = App.store.state;
        const tr = state.trading;
        const side = sideOverride || tr.side;
        tr.side = side;

        const sym = state.activeSymbol;
        const qty = getOrderQtyFromInput();
        const limitPrice = App.utils.parseNumericInput(document.getElementById('input-limit-price')?.value);
        const triggerPrice = App.utils.parseNumericInput(document.getElementById('input-trigger-price')?.value);
        const tp = tr.tpslEnabled ? App.utils.parseNumericInput(document.getElementById('input-tp')?.value) : null;
        const sl = tr.tpslEnabled ? App.utils.parseNumericInput(document.getElementById('input-sl')?.value) : null;

        const res = App.trading.placeOrder({
            symbol: sym,
            mode: tr.mode,
            side,
            orderType: tr.orderType,
            marginMode: tr.marginMode,
            leverage: tr.leverage,
            qty,
            limitPrice,
            triggerPrice,
            tp,
            sl,
            reduceOnly: tr.reduceOnly,
            postOnly: tr.postOnly
        });

        if (!res.ok) {
            showToast(res.error, 'sell');
            App.utils.playSound('alert');
            return;
        }

        showToast(res.message, side === 'buy' ? 'buy' : 'sell');
        tr.sliderPct = 0;
        const sizeInput = document.getElementById('input-order-size');
        if (sizeInput) sizeInput.value = '';
        syncSliderVisual(0);

        syncOrderFormUI();
        App.uiPanels.renderAll();
        App.chart.render();
    }

    function syncChartToolbarUI() {
        const chartState = App.store.state.chart;
        document.querySelectorAll('[data-tf]').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.dataset.tf) === chartState.timeframe);
        });
        document.querySelectorAll('[data-chart-type]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.chartType === chartState.chartType);
        });
        document.querySelectorAll('[data-indicator]').forEach((btn) => {
            const key = btn.dataset.indicator;
            btn.classList.toggle('active', Boolean(chartState.indicators[key]));
        });
        document.querySelectorAll('[data-draw-tool]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.drawTool === chartState.activeTool);
        });

        const soundBtn = document.getElementById('btn-toggle-sound');
        if (soundBtn) soundBtn.classList.toggle('active', App.store.state.ui.soundEnabled);
        const dbgBtn = document.getElementById('btn-toggle-debug');
        if (dbgBtn) dbgBtn.classList.toggle('active', App.store.state.ui.debugDrawerOpen);
    }

    function openModal(id) {
        document.getElementById(id)?.classList.add('open');
        const firstInput = document.querySelector(`#${id} input:not([type="range"])`);
        if (firstInput) setTimeout(() => firstInput.focus(), 40);
    }

    function closeModal(id) {
        document.getElementById(id)?.classList.remove('open');
    }

    function syncLevModal(val) {
        const maxLev = App.store.getActiveMarketConfig().maxLeverage;
        const v = App.utils.clamp(Math.round(Number(val) || 1), 1, maxLev);
        const slider = document.getElementById('modal-lev-slider');
        if (slider) {
            slider.max = maxLev;
            slider.value = v;
        }
        const lbl = document.getElementById('modal-lev-val');
        if (lbl) lbl.textContent = `${v}x`;
        document.querySelectorAll('[data-lev-preset]').forEach((b) => {
            b.classList.toggle('active', Number(b.dataset.levPreset) === v);
        });
    }

    function bindGlobalClicks() {
        // Brand link prevent scroll jump
        document.querySelector('.brand-mark')?.addEventListener('click', (e) => e.preventDefault());

        // Pair search input live filter
        document.getElementById('pair-search')?.addEventListener('input', () => {
            App.uiPanels.renderPairDropdownList();
        });

        // Delegated click handler
        document.addEventListener('click', (e) => {
            // Backdrop click closes modal
            if (e.target.classList?.contains('modal-backdrop') && e.target.classList.contains('open')) {
                e.target.classList.remove('open');
                return;
            }

            // Navigation shortcuts (top bar, Deposit, Account box, Avbl transfer)
            const navBtn = e.target.closest('[data-nav]');
            if (navBtn) {
                const target = navBtn.dataset.nav;
                if (target === 'wallet') {
                    openModal('modal-wallet');
                } else if (target === 'markets') {
                    const dd = document.getElementById('pair-dropdown');
                    dd?.classList.add('open');
                    App.uiPanels.renderPairDropdownList();
                    setTimeout(() => document.getElementById('pair-search')?.focus(), 30);
                } else if (target === 'spot') {
                    switchTradingMode('spot');
                } else if (target === 'futures') {
                    switchTradingMode('futures');
                } else if (target === 'analytics') {
                    openDockTab('analytics');
                }
                return;
            }

            // Pair selector dropdown toggle
            const pairTrigger = e.target.closest('#pair-trigger-btn');
            if (pairTrigger) {
                const dd = document.getElementById('pair-dropdown');
                const willOpen = !dd?.classList.contains('open');
                dd?.classList.toggle('open', willOpen);
                if (willOpen) {
                    App.uiPanels.renderPairDropdownList();
                    setTimeout(() => document.getElementById('pair-search')?.focus(), 30);
                }
                return;
            }
            if (!e.target.closest('.pair-selector-wrap')) {
                document.getElementById('pair-dropdown')?.classList.remove('open');
            }

            // Pair dropdown tabs
            const ddTab = e.target.closest('.pair-dd-tab');
            if (ddTab) {
                document.querySelectorAll('.pair-dd-tab').forEach((t) => t.classList.toggle('active', t === ddTab));
                return;
            }

            // Select symbol (from dropdown, positions table, or footer ticker)
            const symEl = e.target.closest('[data-select-symbol]');
            if (symEl) {
                selectSymbol(symEl.dataset.selectSymbol);
                return;
            }

            // Order book view mode (both / bids / asks)
            const obViewBtn = e.target.closest('[data-ob-view]');
            if (obViewBtn) {
                const mode = obViewBtn.dataset.obView;
                document.querySelectorAll('[data-ob-view]').forEach((b) => b.classList.toggle('active', b === obViewBtn));
                const view = document.getElementById('book-view-book');
                if (view) {
                    view.classList.remove('ob-mode-bids', 'ob-mode-asks');
                    if (mode === 'bids') view.classList.add('ob-mode-bids');
                    else if (mode === 'asks') view.classList.add('ob-mode-asks');
                }
                return;
            }

            // Click order book / trade price to populate Limit price
            const fillEl = e.target.closest('[data-fill-price]');
            if (fillEl) {
                const price = Number(fillEl.dataset.fillPrice);
                const sym = App.store.state.activeSymbol;
                if (App.store.state.trading.orderType === 'market') {
                    App.store.state.trading.orderType = 'limit';
                }
                const limitInput = document.getElementById('input-limit-price');
                if (limitInput) limitInput.value = price.toFixed(App.config.MARKETS[sym].priceDecimals);
                syncOrderFormUI();
                return;
            }

            // Sim transport speeds
            const speedBtn = e.target.closest('[data-sim-speed]');
            if (speedBtn) {
                App.simulation.setSpeed(Number(speedBtn.dataset.simSpeed));
                App.uiPanels.renderHeaderAndMarkets();
                return;
            }

            // Book / Depth / Trades subtabs
            const bookTabBtn = e.target.closest('[data-book-tab]');
            if (bookTabBtn) {
                App.store.state.ui.bookTab = bookTabBtn.dataset.bookTab;
                App.uiPanels.renderBookPanel();
                return;
            }

            // Bottom dock tabs
            const dockTabBtn = e.target.closest('[data-dock-tab]');
            if (dockTabBtn) {
                openDockTab(dockTabBtn.dataset.dockTab);
                return;
            }

            // Close futures position (partial or full)
            const closeBtn = e.target.closest('[data-close-pos]');
            if (closeBtn) {
                const res = App.trading.closePosition(closeBtn.dataset.closePos, Number(closeBtn.dataset.closeRatio || 1));
                showToast(res.ok ? res.message : res.error, res.ok ? 'info' : 'sell');
                App.uiPanels.renderAll();
                App.chart.render();
                return;
            }

            // Reverse futures position
            const revBtn = e.target.closest('[data-reverse-pos]');
            if (revBtn) {
                const res = App.trading.reversePosition(revBtn.dataset.reversePos);
                showToast(res.ok ? `Reversed: ${res.message}` : res.error, res.ok ? 'accent' : 'sell');
                App.uiPanels.renderAll();
                App.chart.render();
                return;
            }

            // Edit TP/SL modal open
            const tpslBtn = e.target.closest('[data-edit-tpsl]');
            if (tpslBtn) {
                const pos = App.store.state.account.positions.find((p) => p.id === tpslBtn.dataset.editTpsl);
                if (pos) {
                    editingPosId = pos.id;
                    const cfg = App.config.MARKETS[pos.symbol];
                    document.getElementById('modal-tpsl-subtitle').textContent =
                        `${cfg.base}USDT ${pos.side.toUpperCase()} ${pos.leverage}x · Entry ${App.utils.formatPrice(pos.entryPrice, pos.symbol)}`;
                    document.getElementById('modal-tp-input').value = pos.tp || '';
                    document.getElementById('modal-sl-input').value = pos.sl || '';
                    openModal('modal-tpsl');
                }
                return;
            }

            // Sell 100% spot holding from Positions table
            const sellSpotBtn = e.target.closest('[data-sell-spot]');
            if (sellSpotBtn) {
                const sym = sellSpotBtn.dataset.sellSpot;
                const h = App.store.state.account.spotHoldings[sym];
                if (h && h.qty > 0) {
                    const res = App.trading.placeOrder({
                        symbol: sym,
                        mode: 'spot',
                        side: 'sell',
                        orderType: 'market',
                        qty: h.qty
                    });
                    showToast(res.ok ? res.message : res.error, res.ok ? 'buy' : 'sell');
                    App.uiPanels.renderAll();
                    App.chart.render();
                }
                return;
            }

            // Cancel single order
            const cancelOrdBtn = e.target.closest('[data-cancel-order]');
            if (cancelOrdBtn) {
                if (App.trading.cancelOrder(cancelOrdBtn.dataset.cancelOrder)) {
                    showToast('Pending order canceled', 'info');
                    App.uiPanels.renderAll();
                    App.chart.render();
                }
                return;
            }

            // Close modal via data-close-modal
            const closeMod = e.target.closest('[data-close-modal]');
            if (closeMod) {
                closeModal(closeMod.dataset.closeModal);
                return;
            }
        });

        // Header static buttons
        document.getElementById('btn-sim-play')?.addEventListener('click', () => {
            App.simulation.togglePlay();
            App.uiPanels.renderHeaderAndMarkets();
            App.uiPanels.renderStatusBar();
        });
        document.getElementById('btn-sim-step')?.addEventListener('click', () => {
            App.simulation.pause();
            App.simulation.stepTick();
        });
        document.getElementById('btn-toggle-theme')?.addEventListener('click', toggleTheme);
        document.getElementById('btn-toggle-sound')?.addEventListener('click', () => {
            App.store.state.ui.soundEnabled = !App.store.state.ui.soundEnabled;
            App.store.scheduleSave();
            syncChartToolbarUI();
            showToast(`Sound effects ${App.store.state.ui.soundEnabled ? 'enabled' : 'muted'}`, 'info');
        });
        document.getElementById('btn-currency-cycle')?.addEventListener('click', () => {
            const order = ['PHP', 'EUR', 'NONE'];
            const idx = order.indexOf(App.store.state.ui.secondaryCurrency);
            App.store.state.ui.secondaryCurrency = order[(idx + 1) % order.length];
            const btn = document.getElementById('btn-currency-cycle');
            if (btn) btn.textContent = App.store.state.ui.secondaryCurrency === 'NONE' ? 'USD' : App.store.state.ui.secondaryCurrency;
            App.store.scheduleSave();
            App.uiPanels.renderAll();
        });
        document.getElementById('btn-open-wallet')?.addEventListener('click', () => openModal('modal-wallet'));
        document.getElementById('btn-toggle-debug')?.addEventListener('click', () => {
            App.store.state.ui.debugDrawerOpen = !App.store.state.ui.debugDrawerOpen;
            document.getElementById('debug-drawer')?.classList.toggle('open', App.store.state.ui.debugDrawerOpen);
            syncChartToolbarUI();
            if (App.store.state.ui.debugDrawerOpen) App.uiPanels.renderDebugDrawer();
        });
        document.getElementById('btn-close-debug')?.addEventListener('click', () => {
            App.store.state.ui.debugDrawerOpen = false;
            document.getElementById('debug-drawer')?.classList.remove('open');
            syncChartToolbarUI();
        });
        document.getElementById('debug-module-filter')?.addEventListener('change', (e) => {
            App.uiPanels.setDebugFilter(e.target.value);
        });
        document.getElementById('btn-debug-clear')?.addEventListener('click', () => {
            App.debug.clearLogs();
            App.uiPanels.renderDebugDrawer();
        });
        document.getElementById('btn-debug-dump')?.addEventListener('click', () => {
            App.debug.dumpState();
            showToast('State snapshot logged to DevTools Console', 'info');
        });
        document.getElementById('btn-debug-verbose')?.addEventListener('click', (e) => {
            App.debug.setVerbose(!App.debug.isVerbose());
            e.currentTarget.classList.toggle('accent', App.debug.isVerbose());
        });

        // Order book tick size change
        document.getElementById('ob-tick-select')?.addEventListener('change', (e) => {
            App.orderbook.setTickSize(App.store.state.activeSymbol, e.target.value);
            App.uiPanels.renderBookPanel();
        });

        // Dock header quick actions
        document.getElementById('btn-close-all-pos')?.addEventListener('click', () => {
            const count = App.trading.closeAllPositions();
            showToast(count > 0 ? `Closed ${count} open position(s)` : 'No open futures positions to close', 'info');
            App.uiPanels.renderAll();
            App.chart.render();
        });
        document.getElementById('btn-cancel-all-orders')?.addEventListener('click', () => {
            const count = App.trading.cancelAllOrders();
            showToast(count > 0 ? `Canceled ${count} pending order(s)` : 'No pending orders', 'info');
            App.uiPanels.renderAll();
            App.chart.render();
        });
        document.getElementById('btn-export-csv')?.addEventListener('click', () => {
            const ok = App.utils.exportTradesCSV(App.store.state.account.tradeHistory);
            showToast(ok ? 'Exported trade history CSV' : 'No trades to export yet', ok ? 'buy' : 'info');
        });
        document.getElementById('btn-dock-collapse')?.addEventListener('click', () => {
            App.store.state.ui.dockCollapsed = !App.store.state.ui.dockCollapsed;
            document.getElementById('bottom-dock')?.classList.toggle('collapsed', App.store.state.ui.dockCollapsed);
            setTimeout(() => {
                App.chart.resize();
                if (App.store.state.ui.bookTab === 'depth') App.uiPanels.renderBookPanel();
            }, 40);
        });
    }

    function bindOrderFormEvents() {
        document.getElementById('btn-mode-spot')?.addEventListener('click', () => switchTradingMode('spot'));
        document.getElementById('btn-mode-futures')?.addEventListener('click', () => switchTradingMode('futures'));

        document.getElementById('btn-margin-mode')?.addEventListener('click', () => {
            const tr = App.store.state.trading;
            tr.marginMode = tr.marginMode === 'isolated' ? 'cross' : 'isolated';
            App.store.scheduleSave();
            syncOrderFormUI();
            showToast(`Margin mode switched to ${tr.marginMode === 'cross' ? 'Cross' : 'Isolated'}`, 'info');
        });
        document.getElementById('btn-open-leverage')?.addEventListener('click', () => {
            syncLevModal(App.store.state.trading.leverage);
            openModal('modal-leverage');
        });

        document.getElementById('tab-side-buy')?.addEventListener('click', () => {
            App.store.state.trading.side = 'buy';
            App.store.state.trading.sliderPct = 0;
            syncOrderFormUI();
        });
        document.getElementById('tab-side-sell')?.addEventListener('click', () => {
            App.store.state.trading.side = 'sell';
            App.store.state.trading.sliderPct = 0;
            syncOrderFormUI();
        });

        document.querySelectorAll('[data-order-type]').forEach((btn) => {
            btn.addEventListener('click', () => {
                App.store.state.trading.orderType = btn.dataset.orderType;
                const sym = App.store.state.activeSymbol;
                const m = App.store.state.markets[sym];
                const limitInput = document.getElementById('input-limit-price');
                if (btn.dataset.orderType !== 'market' && limitInput && m) {
                    limitInput.value = m.price.toFixed(App.config.MARKETS[sym].priceDecimals);
                }
                syncOrderFormUI();
            });
        });

        document.getElementById('btn-size-unit')?.addEventListener('click', () => {
            const tr = App.store.state.trading;
            tr.sizeUnit = tr.sizeUnit === 'base' ? 'usdt' : 'base';
            const input = document.getElementById('input-order-size');
            if (input) input.value = '';
            tr.sliderPct = 0;
            App.store.scheduleSave();
            syncOrderFormUI();
        });

        document.getElementById('input-order-size')?.addEventListener('input', () => {
            App.store.state.trading.sliderPct = 0;
            syncSliderVisual(0);
            updateOrderPreview();
        });
        document.getElementById('input-limit-price')?.addEventListener('input', updateOrderPreview);

        document.getElementById('order-pct-slider')?.addEventListener('input', (e) => {
            applySliderPercent(Number(e.target.value));
        });

        document.getElementById('chk-tpsl')?.addEventListener('change', (e) => {
            App.store.state.trading.tpslEnabled = e.target.checked;
            syncOrderFormUI();
        });
        document.getElementById('chk-reduce-only')?.addEventListener('change', (e) => {
            App.store.state.trading.reduceOnly = e.target.checked;
        });
        document.getElementById('chk-post-only')?.addEventListener('change', (e) => {
            App.store.state.trading.postOnly = e.target.checked;
        });

        // Spot single CTA + Futures dual CTAs
        document.getElementById('btn-submit-order')?.addEventListener('click', () => submitOrder());
        document.getElementById('btn-submit-long')?.addEventListener('click', () => submitOrder('buy'));
        document.getElementById('btn-submit-short')?.addEventListener('click', () => submitOrder('sell'));
    }

    function bindChartToolbarEvents() {
        document.querySelectorAll('[data-tf]').forEach((btn) => {
            btn.addEventListener('click', () => {
                App.store.state.chart.timeframe = Number(btn.dataset.tf);
                App.store.scheduleSave();
                syncChartToolbarUI();
                App.chart.resetView();
            });
        });

        document.querySelectorAll('[data-chart-type]').forEach((btn) => {
            btn.addEventListener('click', () => {
                App.store.state.chart.chartType = btn.dataset.chartType;
                App.store.scheduleSave();
                syncChartToolbarUI();
                App.chart.render();
            });
        });

        document.querySelectorAll('[data-indicator]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.dataset.indicator;
                App.store.state.chart.indicators[key] = !App.store.state.chart.indicators[key];
                App.store.scheduleSave();
                syncChartToolbarUI();
                App.chart.render();
            });
        });

        document.querySelectorAll('[data-draw-tool]').forEach((btn) => {
            btn.addEventListener('click', () => App.chart.setTool(btn.dataset.drawTool));
        });

        document.getElementById('btn-draw-undo')?.addEventListener('click', () => App.chart.undoDrawing());
        document.getElementById('btn-draw-clear')?.addEventListener('click', () => {
            App.chart.clearDrawings();
            showToast('Cleared drawings on active chart', 'info');
        });

        document.getElementById('btn-chart-zoom-in')?.addEventListener('click', () => App.chart.zoomBy(0.8));
        document.getElementById('btn-chart-zoom-out')?.addEventListener('click', () => App.chart.zoomBy(1.25));
        document.getElementById('btn-chart-reset')?.addEventListener('click', () => App.chart.resetView());
    }

    function bindModals() {
        // Leverage Modal
        const levSlider = document.getElementById('modal-lev-slider');
        levSlider?.addEventListener('input', (e) => syncLevModal(e.target.value));
        document.querySelectorAll('[data-lev-step]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const cur = Number(levSlider?.value || 1);
                syncLevModal(cur + Number(btn.dataset.levStep));
            });
        });
        document.querySelectorAll('[data-lev-preset]').forEach((btn) => {
            btn.addEventListener('click', () => syncLevModal(btn.dataset.levPreset));
        });
        document.getElementById('btn-confirm-leverage')?.addEventListener('click', () => {
            const v = Number(levSlider?.value || 20);
            App.store.state.trading.leverage = v;
            App.store.scheduleSave();
            closeModal('modal-leverage');
            syncOrderFormUI();
            showToast(`Leverage updated to ${v}x`, 'accent');
        });

        // Edit TP/SL Modal
        document.getElementById('btn-confirm-tpsl')?.addEventListener('click', () => {
            if (!editingPosId) return;
            const tp = App.utils.parseNumericInput(document.getElementById('modal-tp-input')?.value);
            const sl = App.utils.parseNumericInput(document.getElementById('modal-sl-input')?.value);
            const res = App.trading.updatePositionTPSL(editingPosId, tp, sl);
            if (!res.ok) {
                showToast(res.error, 'sell');
                return;
            }
            closeModal('modal-tpsl');
            showToast('Position TP/SL levels updated', 'buy');
            App.uiPanels.renderAll();
            App.chart.render();
        });

        // Wallet Deposit / Reset Modal
        document.querySelectorAll('[data-quick-deposit]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const amt = Number(btn.dataset.quickDeposit);
                if (App.store.depositFunds(amt)) {
                    showToast(`Deposited +${App.utils.formatNum(amt)} virtual USDT`, 'buy');
                    App.uiPanels.renderAll();
                    syncOrderFormUI();
                }
            });
        });
        document.getElementById('btn-reset-account')?.addEventListener('click', () => {
            const startBal = App.utils.parseNumericInput(document.getElementById('modal-reset-balance')?.value) || 1000;
            App.store.resetAccount(startBal);
            closeModal('modal-wallet');
            showToast(`Account reset to ${App.utils.formatNum(startBal)} USDT`, 'accent');
            syncOrderFormUI();
            App.uiPanels.renderAll();
            App.chart.render();
        });

        // Text Drawing Modal
        document.getElementById('btn-confirm-text')?.addEventListener('click', () => {
            const input = document.getElementById('modal-text-input');
            App.chart.confirmTextDrawing(input?.value || '');
            if (input) input.value = '';
            closeModal('modal-text');
        });
        document.getElementById('modal-text-input')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') document.getElementById('btn-confirm-text')?.click();
        });
    }

    function bindDockResizer() {
        const resizer = document.getElementById('dock-resizer');
        const dock = document.getElementById('bottom-dock');
        if (!resizer || !dock) return;

        // Restore persisted dock height if user previously dragged it
        const savedH = Number(App.store.state.ui.dockHeight);
        if (Number.isFinite(savedH) && savedH >= 44) {
            dock.style.height = `${App.utils.clamp(savedH, 44, window.innerHeight * 0.55)}px`;
            setTimeout(() => App.chart.resize(), 0);
        }

        let dragging = false;
        let startY = 0;
        let startH = 0;

        resizer.addEventListener('mousedown', (e) => {
            dragging = true;
            startY = e.clientY;
            startH = dock.getBoundingClientRect().height;
            if (App.store.state.ui.dockCollapsed) {
                App.store.state.ui.dockCollapsed = false;
                dock.classList.remove('collapsed');
                dock.style.height = `${startH}px`;
            }
            resizer.classList.add('dragging');
            document.body.style.userSelect = 'none';
        });
        window.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            const dy = startY - e.clientY;
            const nextH = App.utils.clamp(startH + dy, 44, window.innerHeight * 0.55);
            dock.style.height = `${nextH}px`;
            App.chart.resize();
            if (App.store.state.ui.bookTab === 'depth') App.uiPanels.renderBookPanel();
        });
        window.addEventListener('mouseup', () => {
            if (!dragging) return;
            dragging = false;
            resizer.classList.remove('dragging');
            document.body.style.userSelect = '';
            App.store.state.ui.dockHeight = Math.round(dock.getBoundingClientRect().height);
            App.store.scheduleSave();
            App.chart.resize();
            if (App.store.state.ui.bookTab === 'depth') App.uiPanels.renderBookPanel();
        });
    }

    function bindKeyboardShortcuts() {
        window.addEventListener('keydown', (e) => {
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

            if (e.code === 'Space') {
                e.preventDefault();
                App.simulation.togglePlay();
                App.uiPanels.renderHeaderAndMarkets();
                App.uiPanels.renderStatusBar();
            } else if (e.key === 'b' || e.key === 'B') {
                App.store.state.trading.side = 'buy';
                syncOrderFormUI();
            } else if (e.key === 's' || e.key === 'S') {
                App.store.state.trading.side = 'sell';
                syncOrderFormUI();
            } else if (e.altKey && (e.key === 'd' || e.key === 'D')) {
                e.preventDefault();
                document.getElementById('btn-toggle-debug')?.click();
            } else if (e.key === 'Escape') {
                App.chart.setTool('cursor');
                document.getElementById('pair-dropdown')?.classList.remove('open');
                document.querySelectorAll('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
            }
        });
    }

    App.register('uiControls', {
        init,
        syncOrderFormUI,
        syncChartToolbarUI,
        updateOrderPreview,
        selectSymbol,
        showToast,
        showNewsBanner
    });
})(window.CryptoSim);
