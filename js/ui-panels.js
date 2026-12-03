/**
 * @module uiPanels
 * Renders all live data panels (Binance Futures/Spot style):
 * - Top Navbar Equity, Market Switcher dropdown (with search + 4-col grid), Transport
 * - Ticker Strip (Price, Mark, Funding, 24h Change, High/Low, Volume, Regime)
 * - Middle Column (Order Book with view toggle & ratio bar, Market Depth Canvas, Recent Trades Tape)
 * - Right Column Account Overview Box (Margin Ratio gauge, Margin Balance, Wallet, uPNL, Spot)
 * - Bottom Dock Tabs (Positions + Spot Holdings, Open Orders, Trade History, Assets & Analytics)
 * - Status Footer (Connection status + clickable live market ticker strip)
 * - Built-in Per-Module Debug Inspector Drawer
 */
(function (App) {
    'use strict';

    let debugModuleFilter = 'all';

    function renderAll() {
        renderHeaderAndMarkets();
        renderTicker();
        renderBookPanel();
        renderAccountBox();
        renderDockBadges();
        renderActiveDockTab();
        renderStatusBar();
        if (App.store.state.ui.debugDrawerOpen) {
            renderDebugDrawer();
        }
    }

    function renderHeaderAndMarkets() {
        const state = App.store.state;
        const sym = state.activeSymbol;
        const cfg = App.config.MARKETS[sym];
        const market = state.markets[sym];
        const isFutures = state.trading.mode === 'futures';
        const summary = App.trading.getPortfolioSummary();

        // Top nav Spot/Futures active state
        document.getElementById('nav-spot')?.classList.toggle('active', !isFutures);
        document.getElementById('nav-futures')?.classList.toggle('active', isFutures);

        // Active pair trigger (Binance symbol header)
        const pairSymbolEl = document.getElementById('active-pair-symbol');
        const pairKindEl = document.getElementById('active-pair-kind');
        const pairNameEl = document.getElementById('active-pair-name');
        const pairDotEl = document.getElementById('active-pair-dot');
        const displayPair = isFutures ? `${cfg.base}${cfg.quote}` : `${cfg.base}/${cfg.quote}`;
        if (pairSymbolEl) pairSymbolEl.textContent = displayPair;
        if (pairKindEl) pairKindEl.textContent = isFutures ? 'Perpetual' : 'Spot';
        if (pairNameEl) pairNameEl.textContent = `· ${cfg.name}`;
        if (pairDotEl) {
            pairDotEl.style.background = cfg.color;
            pairDotEl.textContent = cfg.base.charAt(0);
        }

        // Update browser tab title like Binance
        if (market) {
            document.title = `${App.utils.formatPrice(market.price, sym)} | ${displayPair} | CryptoSim Exchange`;
        }

        // Top equity widget
        const eqEl = document.getElementById('header-equity');
        const pnlEl = document.getElementById('header-pnl');
        const eqSecEl = document.getElementById('header-equity-sec');
        if (eqEl) eqEl.textContent = `${App.utils.formatNum(summary.totalEquity)} USDT`;
        if (eqSecEl) {
            const sec = App.utils.formatSecondary(summary.totalEquity, state);
            eqSecEl.textContent = sec;
            eqSecEl.style.display = sec ? 'inline' : 'none';
        }
        if (pnlEl) {
            const cls = summary.netPnl > 0.005 ? 'text-buy' : (summary.netPnl < -0.005 ? 'text-sell' : 'text-muted');
            pnlEl.className = `mono text-[11px] font-medium ${cls}`;
            pnlEl.textContent = `${App.utils.formatSigned(summary.netPnlPct)}%`;
        }

        // Market dropdown list (4 columns: Symbols, Last Price, 24h Chg, Volume) with live search filter
        renderPairDropdownList();

        // Transport state
        const playBtn = document.getElementById('btn-sim-play');
        if (playBtn) {
            const running = state.sim.running;
            playBtn.classList.toggle('active', running);
            playBtn.classList.toggle('paused', !running);
            playBtn.innerHTML = running
                ? `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg><span>Live</span>`
                : `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg><span>Paused</span>`;
        }
        document.querySelectorAll('[data-sim-speed]').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.dataset.simSpeed) === state.sim.speed);
        });
    }

    function renderPairDropdownList() {
        const listEl = document.getElementById('pair-dropdown-list');
        if (!listEl) return;
        const state = App.store.state;
        const sym = state.activeSymbol;
        const isFutures = state.trading.mode === 'futures';
        const q = (document.getElementById('pair-search')?.value || '').trim().toLowerCase();

        const matches = App.config.MARKET_LIST.filter((s) => {
            if (!q) return true;
            const c = App.config.MARKETS[s];
            return s.toLowerCase().includes(q)
                || c.base.toLowerCase().includes(q)
                || c.name.toLowerCase().includes(q);
        });

        if (!matches.length) {
            listEl.innerHTML = `<div class="text-center text-muted py-6 text-[12px]">No matching pairs</div>`;
            return;
        }

        listEl.innerHTML = matches.map((s) => {
            const c = App.config.MARKETS[s];
            const m = state.markets[s];
            if (!m) return '';
            const chg = m.open24h > 0 ? ((m.price - m.open24h) / m.open24h) * 100 : 0;
            const chgCls = chg >= 0 ? 'text-buy' : 'text-sell';
            const activeCls = s === sym ? 'active' : '';
            const label = isFutures
                ? `<span class="font-medium text-main">${c.base}USDT</span><span class="mini-tag ml-1.5">Perp</span>`
                : `<span class="font-medium text-main">${c.base}</span><span class="text-muted">/USDT</span>`;
            return `
                <div class="pair-item ${activeCls}" data-select-symbol="${s}">
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="w-4 h-4 rounded-full shrink-0 inline-flex items-center justify-center text-[9px] font-bold text-white" style="background:${c.color}">${c.base.charAt(0)}</span>
                        <span class="truncate">${label}</span>
                    </div>
                    <div class="text-right mono text-main">${App.utils.formatPrice(m.price, s)}</div>
                    <div class="text-right mono ${chgCls}">${App.utils.formatSigned(chg)}%</div>
                    <div class="text-right mono text-muted">${App.utils.formatCompact(m.volume24hUsd)}</div>
                </div>
            `;
        }).join('');
    }

    function renderTicker() {
        const state = App.store.state;
        const sym = state.activeSymbol;
        const market = state.markets[sym];
        if (!market) return;

        const priceEl = document.getElementById('ticker-last-price');
        const priceSecEl = document.getElementById('ticker-last-sec');
        const up = market.price >= market.prevPrice;
        if (priceEl) {
            priceEl.textContent = App.utils.formatPrice(market.price, sym);
            priceEl.className = `ticker-price mono ${up ? 'text-buy' : 'text-sell'}`;
        }
        if (priceSecEl) {
            const sec = App.utils.formatSecondary(market.price, state);
            priceSecEl.textContent = sec || `$${App.utils.formatPrice(market.price, sym)}`;
        }

        const chg = market.open24h > 0 ? ((market.price - market.open24h) / market.open24h) * 100 : 0;
        const chgAbs = market.price - market.open24h;
        const chgEl = document.getElementById('ticker-24h-chg');
        if (chgEl) {
            const dec = App.config.MARKETS[sym].priceDecimals;
            chgEl.textContent = `${App.utils.formatSigned(chgAbs, dec)} ${App.utils.formatSigned(chg)}%`;
            chgEl.className = `ticker-value mono ${chg >= 0 ? 'text-buy' : 'text-sell'}`;
        }

        const setTxt = (id, txt) => {
            const el = document.getElementById(id);
            if (el) el.textContent = txt;
        };

        setTxt('ticker-mark', App.utils.formatPrice(market.markPrice, sym));
        setTxt('ticker-high', App.utils.formatPrice(market.high24h, sym));
        setTxt('ticker-low', App.utils.formatPrice(market.low24h, sym));
        setTxt('ticker-vol', App.utils.formatCompact(market.volume24hUsd));

        const fundEl = document.getElementById('ticker-funding');
        if (fundEl) {
            const ratePct = (market.fundingRate * 100).toFixed(4);
            const cd = App.utils.formatCountdown(state.sim.fundingCountdown);
            fundEl.textContent = `${market.fundingRate >= 0 ? '+' : ''}${ratePct}% / ${cd}`;
            fundEl.className = `ticker-value mono ${market.fundingRate >= 0 ? 'text-accent' : 'text-buy'}`;
        }

        const regime = App.config.REGIMES[state.sim.currentRegime] || App.config.REGIMES.ranging;
        const regEl = document.getElementById('ticker-regime-pill');
        if (regEl) {
            regEl.style.color = regime.color;
            regEl.innerHTML = `<span class="regime-dot" style="background:${regime.color}"></span><span>${regime.label}</span>`;
        }
    }

    function renderBookPanel() {
        const state = App.store.state;
        const sym = state.activeSymbol;
        const tab = state.ui.bookTab;
        const cfg = App.config.MARKETS[sym];

        document.getElementById('book-view-book')?.classList.toggle('hidden', tab !== 'book');
        document.getElementById('book-view-depth')?.classList.toggle('hidden', tab !== 'depth');
        document.getElementById('book-view-trades')?.classList.toggle('hidden', tab !== 'trades');

        document.querySelectorAll('[data-book-tab]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.bookTab === tab);
        });

        const baseUnitEl = document.getElementById('ob-base-unit');
        if (baseUnitEl && cfg) baseUnitEl.textContent = cfg.base;

        // Tick size dropdown sync
        const tickSel = document.getElementById('ob-tick-select');
        if (tickSel && cfg && tickSel.dataset.symbol !== sym) {
            tickSel.dataset.symbol = sym;
            const curTick = App.orderbook.getTickSize(sym);
            tickSel.innerHTML = cfg.tickSizes.map((t) =>
                `<option value="${t}" ${t === curTick ? 'selected' : ''}>${t}</option>`
            ).join('');
        }

        const book = App.orderbook.getBook(sym);
        if (!book) return;

        if (tab === 'book') {
            const asksEl = document.getElementById('ob-asks');
            const bidsEl = document.getElementById('ob-bids');
            const midEl = document.getElementById('ob-mid-price');
            const arrowEl = document.getElementById('ob-mid-arrow');
            const markEl = document.getElementById('ob-mark-price');
            const spreadEl = document.getElementById('ob-spread-val');
            const imbBar = document.getElementById('ob-imbalance-bid');
            const ratioB = document.getElementById('ob-ratio-b');
            const ratioS = document.getElementById('ob-ratio-s');

            if (asksEl) {
                const asksRev = book.asks.slice(0, 14).reverse();
                asksEl.innerHTML = asksRev.map((lvl) => {
                    const pct = Math.min(100, (lvl.cum / book.maxCum) * 100).toFixed(1);
                    return `
                        <div class="ob-row mono" data-fill-price="${lvl.price}">
                            <div class="ob-depth-bar ask" style="width:${pct}%"></div>
                            <span class="text-sell font-semibold">${App.utils.formatPrice(lvl.price, sym)}</span>
                            <span class="text-right text-main">${App.utils.formatQty(lvl.size, sym)}</span>
                            <span class="text-right text-muted">${App.utils.formatCompact(lvl.notional)}</span>
                        </div>
                    `;
                }).join('');
            }

            if (bidsEl) {
                bidsEl.innerHTML = book.bids.slice(0, 14).map((lvl) => {
                    const pct = Math.min(100, (lvl.cum / book.maxCum) * 100).toFixed(1);
                    return `
                        <div class="ob-row mono" data-fill-price="${lvl.price}">
                            <div class="ob-depth-bar bid" style="width:${pct}%"></div>
                            <span class="text-buy font-semibold">${App.utils.formatPrice(lvl.price, sym)}</span>
                            <span class="text-right text-main">${App.utils.formatQty(lvl.size, sym)}</span>
                            <span class="text-right text-muted">${App.utils.formatCompact(lvl.notional)}</span>
                        </div>
                    `;
                }).join('');
            }

            const market = state.markets[sym];
            const up = market && market.price >= market.prevPrice;
            if (midEl) {
                midEl.textContent = App.utils.formatPrice(book.midPrice, sym);
                midEl.className = `ob-mid mono ${up ? 'text-buy' : 'text-sell'}`;
            }
            if (arrowEl) {
                arrowEl.textContent = up ? '↑' : '↓';
                arrowEl.className = `ob-mid-arrow ${up ? 'text-buy' : 'text-sell'}`;
            }
            if (markEl && market) {
                markEl.textContent = App.utils.formatPrice(market.markPrice, sym);
            }
            if (spreadEl) {
                spreadEl.textContent = `Spread ${book.spreadBps.toFixed(1)} bps`;
            }
            const bidPct = Math.round(book.bidRatioPct);
            const askPct = 100 - bidPct;
            if (imbBar) imbBar.style.width = `${book.bidRatioPct.toFixed(1)}%`;
            if (ratioB) ratioB.textContent = `${bidPct}%`;
            if (ratioS) ratioS.textContent = `${askPct}%`;
        } else if (tab === 'depth') {
            App.orderbook.drawDepthChart(document.getElementById('depth-canvas'), sym);
        } else if (tab === 'trades') {
            const tapeEl = document.getElementById('recent-trades-list');
            const market = state.markets[sym];
            if (tapeEl && market) {
                tapeEl.innerHTML = market.recentTrades.map((t) => {
                    const cls = t.side === 'buy' ? 'text-buy' : 'text-sell';
                    const whaleBg = t.isWhale ? 'background: var(--accent-soft);' : '';
                    return `
                        <div class="ob-row mono" style="${whaleBg}" data-fill-price="${t.price}">
                            <span class="${cls} font-semibold">${t.isWhale ? '★ ' : ''}${App.utils.formatPrice(t.price, sym)}</span>
                            <span class="text-right text-main">${App.utils.formatQty(t.qty, sym)}</span>
                            <span class="text-right text-muted">${App.utils.formatTime(t.ts)}</span>
                        </div>
                    `;
                }).join('');
            }
        }
    }

    function renderAccountBox() {
        const summary = App.trading.getPortfolioSummary();
        const walletBalance = summary.usdtBalance + summary.futuresMargin + summary.reservedOrdersUsdt;
        const marginBalance = walletBalance + summary.futuresUnrealized;
        const mr = summary.marginRatio;

        const mrEl = document.getElementById('acc-margin-ratio');
        const gaugeEl = document.getElementById('acc-margin-gauge');
        const mrCls = mr >= 80 ? 'text-sell' : (mr >= 50 ? 'text-accent' : 'text-buy');
        const mrCol = mr >= 80 ? 'var(--sell)' : (mr >= 50 ? 'var(--accent)' : 'var(--buy)');

        if (mrEl) {
            mrEl.textContent = `${mr.toFixed(2)}%`;
            mrEl.className = `mono ${mrCls}`;
        }
        if (gaugeEl) {
            gaugeEl.style.width = `${Math.min(100, mr).toFixed(1)}%`;
            gaugeEl.style.background = mrCol;
        }

        const setTxt = (id, txt, cls) => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = txt;
            if (cls) el.className = cls;
        };

        setTxt('acc-margin-balance', `${App.utils.formatNum(marginBalance)} USDT`);
        setTxt('acc-wallet-balance', `${App.utils.formatNum(walletBalance)} USDT`);

        const upnlCls = summary.futuresUnrealized > 0.005 ? 'mono text-buy'
            : (summary.futuresUnrealized < -0.005 ? 'mono text-sell' : 'mono text-main');
        setTxt('acc-upnl', `${App.utils.formatSigned(summary.futuresUnrealized)} USDT`, upnlCls);
        setTxt('acc-spot-value', `${App.utils.formatNum(summary.spotValue)} USDT`);
    }

    function renderStatusBar() {
        const state = App.store.state;
        const statusLeft = document.querySelector('.status-left');
        const statusText = document.getElementById('status-text');
        if (statusLeft) statusLeft.classList.toggle('paused', !state.sim.running);
        if (statusText) statusText.textContent = state.sim.running ? 'Stable connection' : 'Simulation paused';

        const strip = document.getElementById('footer-ticker');
        if (!strip) return;
        const isFutures = state.trading.mode === 'futures';
        strip.innerHTML = App.config.MARKET_LIST.map((s) => {
            const c = App.config.MARKETS[s];
            const m = state.markets[s];
            if (!m) return '';
            const chg = m.open24h > 0 ? ((m.price - m.open24h) / m.open24h) * 100 : 0;
            const chgCls = chg >= 0 ? 'text-buy' : 'text-sell';
            const label = isFutures ? `${c.base}USDT` : `${c.base}/USDT`;
            return `
                <button class="footer-tick mono" data-select-symbol="${s}">
                    <span class="ft-sym">${label}</span>
                    <span class="${chgCls}">${App.utils.formatSigned(chg)}%</span>
                    <span class="text-muted">${App.utils.formatPrice(m.price, s)}</span>
                </button>
            `;
        }).join('');
    }

    function renderDockBadges() {
        const acc = App.store.state.account;
        const spotCount = Object.keys(acc.spotHoldings).filter((k) => acc.spotHoldings[k].qty > 0).length;
        const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
        setTxt('badge-positions', acc.positions.length + spotCount);
        setTxt('badge-orders', acc.openOrders.length);
        setTxt('badge-history', acc.tradeHistory.length);
    }

    function renderActiveDockTab() {
        const tab = App.store.state.ui.dockTab;
        document.querySelectorAll('[data-dock-tab]').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.dockTab === tab);
        });
        ['positions', 'orders', 'history', 'analytics'].forEach((name) => {
            const pane = document.getElementById(`dock-pane-${name}`);
            if (pane) pane.classList.toggle('hidden', name !== tab);
        });

        if (tab === 'positions') renderPositionsPane();
        else if (tab === 'orders') renderOrdersPane();
        else if (tab === 'history') renderHistoryPane();
        else if (tab === 'analytics') renderAnalyticsPane();
    }

    function emptyStateRow(colspan, message) {
        return `
            <tr>
                <td colspan="${colspan}">
                    <div class="empty-state">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                            <polyline points="14 2 14 8 20 8"/>
                            <line x1="9" y1="13" x2="15" y2="13"/>
                            <line x1="9" y1="17" x2="13" y2="17"/>
                        </svg>
                        <span>${message}</span>
                    </div>
                </td>
            </tr>
        `;
    }

    function renderPositionsPane() {
        const container = document.getElementById('dock-positions-body');
        if (!container) return;
        const state = App.store.state;
        const acc = state.account;

        const spotRows = Object.keys(acc.spotHoldings)
            .filter((sym) => acc.spotHoldings[sym] && acc.spotHoldings[sym].qty > 1e-9)
            .map((sym) => {
                const h = acc.spotHoldings[sym];
                const cfg = App.config.MARKETS[sym];
                const m = state.markets[sym];
                const mark = m ? m.price : h.avgEntry;
                const val = h.qty * mark;
                const pnl = (mark - h.avgEntry) * h.qty;
                const roe = h.avgEntry > 0 ? ((mark - h.avgEntry) / h.avgEntry) * 100 : 0;
                const pnlCls = pnl >= 0 ? 'text-buy' : 'text-sell';
                return `
                    <tr>
                        <td>
                            <div class="sym-cell spot">
                                <span class="sym-bar"></span>
                                <div>
                                    <button class="sym-name" data-select-symbol="${sym}">${cfg.base}/USDT</button>
                                    <div class="sym-meta"><span class="mini-tag accent">Spot</span></div>
                                </div>
                            </div>
                        </td>
                        <td class="num mono">${App.utils.formatQty(h.qty, sym)} ${cfg.base}</td>
                        <td class="num mono">${App.utils.formatPrice(h.avgEntry, sym)}</td>
                        <td class="num mono">${App.utils.formatPrice(mark, sym)}</td>
                        <td class="num mono text-muted">--</td>
                        <td class="num mono">${App.utils.formatNum(val)} USDT</td>
                        <td class="num mono font-medium ${pnlCls}">
                            ${App.utils.formatSigned(pnl)} USDT (${App.utils.formatSigned(roe)}%)
                        </td>
                        <td class="num text-muted">--</td>
                        <td class="num">
                            <button class="text-link" data-sell-spot="${sym}">Sell Market</button>
                        </td>
                    </tr>
                `;
            });

        const futRows = acc.positions.map((pos) => {
            const cfg = App.config.MARKETS[pos.symbol];
            const m = state.markets[pos.symbol];
            const mark = m ? m.price : pos.entryPrice;
            const pnl = App.trading.calcPositionPnl(pos, mark);
            const roe = pos.margin > 0 ? (pnl / pos.margin) * 100 : 0;
            const pnlCls = pnl >= 0 ? 'text-buy' : 'text-sell';
            const sizeCls = pos.side === 'long' ? 'text-buy' : 'text-sell';
            const signPrefix = pos.side === 'short' ? '-' : '';
            const secPnl = App.utils.formatSecondary(pnl, state);
            const tpslStr = `${pos.tp ? App.utils.formatPrice(pos.tp, pos.symbol) : '--'} / ${pos.sl ? App.utils.formatPrice(pos.sl, pos.symbol) : '--'}`;
            return `
                <tr>
                    <td>
                        <div class="sym-cell ${pos.side}">
                            <span class="sym-bar"></span>
                            <div>
                                <button class="sym-name" data-select-symbol="${pos.symbol}">${cfg.base}USDT</button>
                                <div class="sym-meta">
                                    <span class="mini-tag">Perp</span>
                                    <span class="mini-tag ${pos.side === 'long' ? 'buy' : 'sell'}">${pos.leverage}x</span>
                                    <span class="mini-tag">${pos.marginMode === 'cross' ? 'Cross' : 'Isolated'}</span>
                                </div>
                            </div>
                        </div>
                    </td>
                    <td class="num mono font-medium ${sizeCls}">${signPrefix}${App.utils.formatQty(pos.qty, pos.symbol)} ${cfg.base}</td>
                    <td class="num mono">${App.utils.formatPrice(pos.entryPrice, pos.symbol)}</td>
                    <td class="num mono">${App.utils.formatPrice(mark, pos.symbol)}</td>
                    <td class="num mono text-accent">${App.utils.formatPrice(pos.liquidationPrice, pos.symbol)}</td>
                    <td class="num mono">${App.utils.formatNum(pos.margin)} USDT</td>
                    <td class="num mono font-medium ${pnlCls}">
                        ${App.utils.formatSigned(pnl)} USDT (${App.utils.formatSigned(roe)}%)
                        ${secPnl ? `<div class="text-[11px] font-normal opacity-75">${secPnl}</div>` : ''}
                    </td>
                    <td class="num mono">
                        <button class="tpsl-edit" data-edit-tpsl="${pos.id}" title="Edit Take Profit / Stop Loss">
                            <span>${tpslStr}</span>
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
                        </button>
                    </td>
                    <td class="num">
                        <div class="inline-flex items-center gap-2">
                            <button class="btn-xs" data-close-pos="${pos.id}" data-close-ratio="0.5" title="Close 50%">50%</button>
                            <button class="btn-xs accent" data-reverse-pos="${pos.id}" title="Reverse Long/Short">Reverse</button>
                            <button class="text-link" data-close-pos="${pos.id}" data-close-ratio="1">Market</button>
                        </div>
                    </td>
                </tr>
            `;
        });

        const allRows = [...futRows, ...spotRows];
        if (!allRows.length) {
            container.innerHTML = emptyStateRow(9, 'You have no open positions.');
            return;
        }
        container.innerHTML = allRows.join('');
    }

    function renderOrdersPane() {
        const container = document.getElementById('dock-orders-body');
        if (!container) return;
        const orders = App.store.state.account.openOrders;
        if (!orders.length) {
            container.innerHTML = emptyStateRow(8, 'You have no open orders.');
            return;
        }

        container.innerHTML = orders.map((o) => {
            const cfg = App.config.MARKETS[o.symbol];
            const status = o.triggered ? 'Active Limit' : `Stop ≥ ${App.utils.formatPrice(o.triggerPrice, o.symbol)}`;
            const symLbl = o.mode === 'futures' ? `${cfg.base}USDT` : `${cfg.base}/USDT`;
            return `
                <tr>
                    <td class="mono text-muted">${App.utils.formatTime(o.ts)}</td>
                    <td>
                        <button class="sym-name" data-select-symbol="${o.symbol}">${symLbl}</button>
                        <span class="mini-tag ml-1">${o.mode === 'spot' ? 'Spot' : 'Perp'}</span>
                    </td>
                    <td>
                        <span class="text-muted capitalize">${o.orderType.replace('_', ' ')}</span>
                        <span class="side-badge ${o.side === 'buy' ? 'long' : 'short'} ml-1">${o.side}</span>
                    </td>
                    <td class="num mono">${App.utils.formatQty(o.qty, o.symbol)} ${cfg.base}</td>
                    <td class="num mono font-medium">${App.utils.formatPrice(o.limitPrice, o.symbol)}</td>
                    <td class="num mono text-muted">${o.triggerPrice ? App.utils.formatPrice(o.triggerPrice, o.symbol) : '--'}</td>
                    <td class="text-secondary">${status}</td>
                    <td class="num">
                        <button class="text-link" data-cancel-order="${o.id}">Cancel</button>
                    </td>
                </tr>
            `;
        }).join('');
    }

    function renderHistoryPane() {
        const container = document.getElementById('dock-history-body');
        if (!container) return;
        const state = App.store.state;
        const trades = state.account.tradeHistory.slice(0, 80);
        if (!trades.length) {
            container.innerHTML = emptyStateRow(8, 'You have no trade history yet.');
            return;
        }

        container.innerHTML = trades.map((t) => {
            const cfg = App.config.MARKETS[t.symbol];
            const isGreenSide = t.side === 'buy' || t.side === 'long' || t.side === 'close short';
            const symLbl = cfg ? (t.mode === 'futures' ? `${cfg.base}USDT` : `${cfg.base}/USDT`) : t.symbol;
            let pnlHtml = '<span class="text-muted">--</span>';
            if (t.pnl !== null && t.pnl !== undefined) {
                const cls = t.pnl > 0 ? 'text-buy' : (t.pnl < 0 ? 'text-sell' : 'text-muted');
                const sec = App.utils.formatSecondary(t.pnl, state);
                pnlHtml = `<span class="${cls} font-medium">${App.utils.formatSigned(t.pnl)} USDT${t.roiPct !== null ? ` (${App.utils.formatSigned(t.roiPct)}%)` : ''}</span>${sec ? ` <span class="text-[11px] text-muted">${sec}</span>` : ''}`;
            }
            return `
                <tr>
                    <td class="mono text-muted">${App.utils.formatTime(t.ts)}</td>
                    <td class="font-medium text-main">${symLbl}</td>
                    <td><span class="mini-tag">${t.mode === 'spot' ? 'Spot' : 'Perp'}</span></td>
                    <td><span class="side-badge ${isGreenSide ? 'long' : 'short'}">${t.side}</span></td>
                    <td class="num mono">${App.utils.formatQty(t.qty, t.symbol)}</td>
                    <td class="num mono">${App.utils.formatPrice(t.price, t.symbol)}</td>
                    <td class="num mono text-muted">${App.utils.formatNum(t.fee || 0, 3)}</td>
                    <td class="num mono">${pnlHtml}</td>
                </tr>
            `;
        }).join('');
    }

    function renderAnalyticsPane() {
        const summary = App.trading.getPortfolioSummary();
        const stats = App.trading.getAnalytics();
        const state = App.store.state;

        const setMetric = (id, txt, cls = '') => {
            const el = document.getElementById(id);
            if (!el) return;
            el.textContent = txt;
            if (cls) el.className = `kpi-val mono ${cls}`;
        };

        setMetric('kpi-equity', `${App.utils.formatNum(summary.totalEquity)} USDT`, 'text-accent');
        setMetric('kpi-net-pnl', `${App.utils.formatSigned(summary.netPnl)} USDT`, summary.netPnl >= 0 ? 'text-buy' : 'text-sell');
        setMetric('kpi-winrate', `${stats.winRate.toFixed(1)}% (${stats.wins}W/${stats.losses}L)`, stats.winRate >= 50 ? 'text-buy' : 'text-main');
        setMetric('kpi-pf', stats.profitFactor >= 99 ? '∞' : stats.profitFactor.toFixed(2), stats.profitFactor >= 1.2 ? 'text-buy' : 'text-main');
        setMetric('kpi-drawdown', `-${stats.maxDrawdownPct.toFixed(2)}%`, 'text-sell');
        setMetric('kpi-best', `${App.utils.formatSigned(stats.bestTrade)} USDT`, 'text-buy');
        setMetric('kpi-worst', `${App.utils.formatSigned(stats.worstTrade)} USDT`, 'text-sell');
        setMetric('kpi-fees', `${App.utils.formatNum(stats.totalFeesPaid, 2)} USDT`, 'text-muted');
        setMetric('kpi-funding', `${App.utils.formatSigned(stats.fundingPaid, 2)} USDT`, stats.fundingPaid >= 0 ? 'text-buy' : 'text-sell');
        setMetric('kpi-sec-eq', App.utils.formatSecondary(summary.totalEquity, state) || 'Disabled', 'text-secondary');

        App.chart.drawEquityChart(document.getElementById('equity-canvas'));
    }

    function renderDebugDrawer() {
        const perfEl = document.getElementById('debug-perf-bar');
        if (perfEl) {
            const p = App.debug.perf;
            const mods = App.debug.getModules();
            perfEl.innerHTML = `
                <span>Modules: <b class="text-accent">${mods.length}</b></span>
                <span>Tick: <b class="text-main">${p.lastTickMs.toFixed(2)}ms</b></span>
                <span>Chart: <b class="text-main">${p.lastChartMs.toFixed(2)}ms</b></span>
                <span>Ticks: <b class="text-main">${p.tickCount}</b></span>
            `;
        }

        const filterEl = document.getElementById('debug-module-filter');
        if (filterEl && filterEl.options.length <= 1) {
            const mods = ['all', 'core', 'store', 'simulation', 'orderbook', 'trading', 'chart', 'uiPanels', 'uiControls'];
            filterEl.innerHTML = mods.map((m) => `<option value="${m}">${m === 'all' ? 'All Modules' : m}</option>`).join('');
            filterEl.value = debugModuleFilter;
        }

        const logsEl = document.getElementById('debug-log-list');
        if (logsEl) {
            const logs = App.debug.getLogs(debugModuleFilter).slice(0, 100);
            logsEl.innerHTML = logs.map((l) => {
                const lvlCls = l.level === 'error' ? 'text-sell' : (l.level === 'warn' ? 'text-accent' : 'text-info');
                return `
                    <div class="debug-log-row mono">
                        <span class="text-faint shrink-0">${l.ts}</span>
                        <span class="${lvlCls} font-medium shrink-0">[${l.module}]</span>
                        <span class="text-secondary break-all">${l.message}</span>
                    </div>
                `;
            }).join('');
        }
    }

    function setDebugFilter(mod) {
        debugModuleFilter = mod || 'all';
        renderDebugDrawer();
    }

    App.register('uiPanels', {
        renderAll,
        renderHeaderAndMarkets,
        renderPairDropdownList,
        renderTicker,
        renderBookPanel,
        renderAccountBox,
        renderStatusBar,
        renderDockBadges,
        renderActiveDockTab,
        renderDebugDrawer,
        setDebugFilter
    });
})(window.CryptoSim);
