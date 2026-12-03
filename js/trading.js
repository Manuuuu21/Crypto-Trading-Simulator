/**
 * @module trading
 * Pro Spot & Perpetual Futures Execution, Risk, Order Matching & Analytics Engine.
 * Supports:
 * - Multi-asset simultaneous Spot holdings & Futures positions (Isolated / Cross)
 * - Market, Limit, and Stop-Limit order types with realistic book slippage & Maker/Taker fees
 * - Attached & editable Take-Profit (TP) / Stop-Loss (SL)
 * - Partial Close, Reverse Position, Close All, Funding Settlement, Liquidation checks
 * - Live Equity Curve tracking & Trading Performance Analytics
 */
(function (App) {
    'use strict';

    let equityTickCounter = 0;

    function getMarketPrice(symbol) {
        const m = App.store.state.markets[symbol];
        return m ? m.price : (App.config.MARKETS[symbol]?.defaultPrice || 0);
    }

    function getMarkPrice(symbol) {
        const m = App.store.state.markets[symbol];
        return m ? m.markPrice : getMarketPrice(symbol);
    }

    function calcPositionPnl(pos, refPrice) {
        const price = refPrice !== undefined ? refPrice : getMarketPrice(pos.symbol);
        if (pos.side === 'long') {
            return (price - pos.entryPrice) * pos.qty;
        }
        return (pos.entryPrice - price) * pos.qty;
    }

    function calcLiquidationPrice(side, entryPrice, qty, margin, marginMode, freeUsdt) {
        if (qty <= 0 || entryPrice <= 0) return 0;
        const mmr = App.config.MAINTENANCE_MARGIN_RATE;
        const notional = entryPrice * qty;
        const maintMargin = notional * mmr;
        const collateral = marginMode === 'cross' ? (margin + Math.max(0, freeUsdt)) : margin;
        const usableBuffer = Math.max(0, collateral - maintMargin);

        if (side === 'long') {
            return Math.max(0, entryPrice - (usableBuffer / qty));
        }
        return entryPrice + (usableBuffer / qty);
    }

    function getPortfolioSummary() {
        const state = App.store.state;
        const acc = state.account;

        let spotValue = 0;
        let spotUnrealized = 0;
        Object.keys(acc.spotHoldings).forEach((sym) => {
            const h = acc.spotHoldings[sym];
            if (!h || h.qty <= 0) return;
            const p = getMarketPrice(sym);
            spotValue += h.qty * p;
            spotUnrealized += (p - h.avgEntry) * h.qty;
        });

        let futuresMargin = 0;
        let futuresUnrealized = 0;
        let totalNotional = 0;
        acc.positions.forEach((pos) => {
            const p = getMarketPrice(pos.symbol);
            const pnl = calcPositionPnl(pos, p);
            futuresMargin += pos.margin;
            futuresUnrealized += pnl;
            totalNotional += pos.qty * p;
        });

        let reservedOrdersUsdt = 0;
        acc.openOrders.forEach((o) => {
            reservedOrdersUsdt += (o.reservedUsdt || 0);
        });

        const totalEquity = acc.usdtBalance + reservedOrdersUsdt + spotValue + futuresMargin + futuresUnrealized;
        const netPnl = totalEquity - acc.totalDeposited;
        const netPnlPct = acc.totalDeposited > 0 ? (netPnl / acc.totalDeposited) * 100 : 0;
        const marginRatio = totalEquity > 0 ? ((totalNotional * App.config.MAINTENANCE_MARGIN_RATE) / totalEquity) * 100 : 0;

        return {
            usdtBalance: acc.usdtBalance,
            reservedOrdersUsdt,
            spotValue,
            spotUnrealized,
            futuresMargin,
            futuresUnrealized,
            totalUnrealized: spotUnrealized + futuresUnrealized,
            totalNotional,
            totalEquity,
            netPnl,
            netPnlPct,
            marginRatio
        };
    }

    /**
     * Computes live pre-trade preview metrics (cost, fee, slippage, est liq price).
     */
    function previewOrder(params) {
        const state = App.store.state;
        const acc = state.account;
        const symbol = params.symbol || state.activeSymbol;
        const mode = params.mode || state.trading.mode;
        const side = params.side || state.trading.side;
        const orderType = params.orderType || state.trading.orderType;
        const marginMode = params.marginMode || state.trading.marginMode;
        const leverage = Math.max(1, Number(params.leverage || state.trading.leverage));
        const qty = Math.max(0, Number(params.qty || 0));

        const marketPrice = getMarketPrice(symbol);
        const execPrice = orderType === 'market'
            ? App.orderbook.estimateExecution(symbol, side, qty).fillPrice
            : (Number(params.limitPrice) || marketPrice);

        const slippagePct = orderType === 'market'
            ? App.orderbook.estimateExecution(symbol, side, qty).slippagePct
            : 0;

        const feeRate = orderType === 'market' ? App.config.FEES.taker : App.config.FEES.maker;
        const notional = qty * execPrice;
        const estFee = notional * feeRate;

        let marginRequired = notional;
        let estLiqPrice = 0;

        if (mode === 'futures') {
            marginRequired = notional / leverage;
            const posSide = side === 'buy' ? 'long' : 'short';
            estLiqPrice = calcLiquidationPrice(
                posSide,
                execPrice,
                qty,
                marginRequired,
                marginMode,
                Math.max(0, acc.usdtBalance - marginRequired - estFee)
            );
        }

        const totalRequiredUsdt = mode === 'futures'
            ? (marginRequired + estFee)
            : (side === 'buy' ? (notional + estFee) : 0);

        return {
            symbol,
            execPrice,
            slippagePct,
            notional,
            estFee,
            feeRate,
            marginRequired,
            totalRequiredUsdt,
            estLiqPrice
        };
    }

    function recordTrade(entry) {
        const acc = App.store.state.account;
        const trade = {
            id: App.utils.uid('trd'),
            ts: entry.ts || (App.simulation.getSimClockSec() * 1000),
            symbol: entry.symbol,
            mode: entry.mode,
            side: entry.side,
            orderType: entry.orderType || 'market',
            qty: entry.qty,
            price: entry.price,
            fee: entry.fee || 0,
            pnl: entry.pnl !== undefined ? entry.pnl : null,
            roiPct: entry.roiPct !== undefined ? entry.roiPct : null,
            note: entry.note || ''
        };
        acc.tradeHistory.unshift(trade);
        if (acc.tradeHistory.length > 300) acc.tradeHistory.pop();
        return trade;
    }

    function executeSpotFill({ symbol, side, qty, fillPrice, feeRate, orderType, ts }) {
        const acc = App.store.state.account;
        const cfg = App.config.MARKETS[symbol];
        const notional = qty * fillPrice;
        const fee = notional * feeRate;

        if (side === 'buy') {
            const totalCost = notional + fee;
            if (totalCost > acc.usdtBalance + 0.01) {
                return { ok: false, error: 'Insufficient USDT balance' };
            }
            acc.usdtBalance = Math.max(0, acc.usdtBalance - totalCost);
            acc.totalFeesPaid += fee;

            const existing = acc.spotHoldings[symbol] || { qty: 0, avgEntry: 0 };
            const newQty = existing.qty + qty;
            const newAvg = newQty > 0
                ? ((existing.qty * existing.avgEntry) + (qty * fillPrice)) / newQty
                : fillPrice;
            acc.spotHoldings[symbol] = { qty: newQty, avgEntry: newAvg };

            App.simulation.applyMarketImpact(symbol, notional);
            const tr = recordTrade({ symbol, mode: 'spot', side: 'buy', orderType, qty, price: fillPrice, fee, ts });
            App.utils.playSound('fill');
            App.store.scheduleSave();
            App.events.emit('trade:executed', tr);
            return {
                ok: true,
                message: `Bought ${App.utils.formatQty(qty, symbol)} ${cfg.base} @ ${App.utils.formatPrice(fillPrice, symbol)}`
            };
        } else {
            const existing = acc.spotHoldings[symbol];
            if (!existing || qty > existing.qty + 1e-8) {
                return { ok: false, error: `Insufficient ${cfg.base} balance` };
            }
            const actualQty = Math.min(qty, existing.qty);
            const grossProceeds = actualQty * fillPrice;
            const sellFee = grossProceeds * feeRate;
            const pnl = (fillPrice - existing.avgEntry) * actualQty - sellFee;
            const costBasis = existing.avgEntry * actualQty;
            const roiPct = costBasis > 0 ? (pnl / costBasis) * 100 : 0;

            existing.qty -= actualQty;
            if (existing.qty <= 1e-9) {
                delete acc.spotHoldings[symbol];
            }
            acc.usdtBalance += Math.max(0, grossProceeds - sellFee);
            acc.realizedPnl += pnl;
            acc.totalFeesPaid += sellFee;

            App.simulation.applyMarketImpact(symbol, -grossProceeds);
            const tr = recordTrade({
                symbol,
                mode: 'spot',
                side: 'sell',
                orderType,
                qty: actualQty,
                price: fillPrice,
                fee: sellFee,
                pnl,
                roiPct,
                ts
            });
            App.utils.playSound(pnl >= 0 ? 'close_profit' : 'fill');
            App.store.scheduleSave();
            App.events.emit('trade:executed', tr);
            return {
                ok: true,
                message: `Sold ${App.utils.formatQty(actualQty, symbol)} ${cfg.base} (${App.utils.formatSigned(pnl)} USDT)`
            };
        }
    }

    function executeFuturesFill({ symbol, side, qty, fillPrice, feeRate, leverage, marginMode, tp, sl, reduceOnly, orderType, ts }) {
        const acc = App.store.state.account;
        const cfg = App.config.MARKETS[symbol];
        const posSide = side === 'buy' ? 'long' : 'short';
        const existingIdx = acc.positions.findIndex((p) => p.symbol === symbol);
        const existing = existingIdx >= 0 ? acc.positions[existingIdx] : null;

        // Case 1: Reduce-only validation
        if (reduceOnly) {
            if (!existing || existing.side === posSide) {
                return { ok: false, error: 'Reduce-Only rejected: no opposing open position' };
            }
            qty = Math.min(qty, existing.qty);
        }

        // Case 2: Opposing position exists -> close or flip
        if (existing && existing.side !== posSide) {
            const closeQty = Math.min(qty, existing.qty);
            const closeRatio = closeQty / existing.qty;
            const releasedMargin = existing.margin * closeRatio;
            const closeFee = closeQty * fillPrice * feeRate;
            const rawPnl = existing.side === 'long'
                ? (fillPrice - existing.entryPrice) * closeQty
                : (existing.entryPrice - fillPrice) * closeQty;
            const netPnl = rawPnl - closeFee;
            const roiPct = releasedMargin > 0 ? (netPnl / releasedMargin) * 100 : 0;

            acc.usdtBalance = Math.max(0, acc.usdtBalance + releasedMargin + netPnl);
            acc.realizedPnl += netPnl;
            acc.totalFeesPaid += closeFee;

            existing.qty -= closeQty;
            existing.margin -= releasedMargin;

            if (existing.qty <= 1e-9) {
                acc.positions.splice(existingIdx, 1);
            } else {
                existing.liquidationPrice = calcLiquidationPrice(
                    existing.side,
                    existing.entryPrice,
                    existing.qty,
                    existing.margin,
                    existing.marginMode,
                    acc.usdtBalance
                );
            }

            App.simulation.applyMarketImpact(symbol, (side === 'buy' ? 1 : -1) * closeQty * fillPrice);
            const tr = recordTrade({
                symbol,
                mode: 'futures',
                side: existing.side === 'long' ? 'close long' : 'close short',
                orderType,
                qty: closeQty,
                price: fillPrice,
                fee: closeFee,
                pnl: netPnl,
                roiPct,
                ts
            });
            App.events.emit('trade:executed', tr);

            const remainder = qty - closeQty;
            if (remainder > 1e-8 && !reduceOnly) {
                // Flip remaining qty into new direction
                return executeFuturesFill({
                    symbol,
                    side,
                    qty: remainder,
                    fillPrice,
                    feeRate,
                    leverage,
                    marginMode,
                    tp,
                    sl,
                    reduceOnly: false,
                    orderType,
                    ts
                });
            }

            App.utils.playSound(netPnl >= 0 ? 'close_profit' : 'fill');
            App.store.scheduleSave();
            return {
                ok: true,
                message: `Closed ${App.utils.formatQty(closeQty, symbol)} ${cfg.base} (${App.utils.formatSigned(netPnl)} USDT)`
            };
        }

        // Case 3: Opening new position or scaling into existing same-side position
        const notional = qty * fillPrice;
        const marginReq = notional / leverage;
        const openFee = notional * feeRate;

        if (marginReq + openFee > acc.usdtBalance + 0.01) {
            return { ok: false, error: 'Insufficient available margin' };
        }

        acc.usdtBalance = Math.max(0, acc.usdtBalance - marginReq - openFee);
        acc.totalFeesPaid += openFee;

        if (existing && existing.side === posSide) {
            const totalQty = existing.qty + qty;
            existing.entryPrice = ((existing.entryPrice * existing.qty) + (fillPrice * qty)) / totalQty;
            existing.qty = totalQty;
            existing.margin += marginReq;
            existing.leverage = Math.round((totalQty * existing.entryPrice) / existing.margin);
            if (tp && tp > 0) existing.tp = tp;
            if (sl && sl > 0) existing.sl = sl;
            existing.liquidationPrice = calcLiquidationPrice(
                existing.side,
                existing.entryPrice,
                existing.qty,
                existing.margin,
                existing.marginMode,
                acc.usdtBalance
            );
        } else {
            const newPos = {
                id: App.utils.uid('pos'),
                symbol,
                side: posSide,
                marginMode,
                leverage,
                qty,
                entryPrice: fillPrice,
                margin: marginReq,
                tp: tp && tp > 0 ? tp : null,
                sl: sl && sl > 0 ? sl : null,
                openedAt: ts || Date.now(),
                liquidationPrice: 0
            };
            newPos.liquidationPrice = calcLiquidationPrice(
                posSide,
                fillPrice,
                qty,
                marginReq,
                marginMode,
                acc.usdtBalance
            );
            acc.positions.push(newPos);
        }

        App.simulation.applyMarketImpact(symbol, (side === 'buy' ? 1 : -1) * notional);
        const tr = recordTrade({
            symbol,
            mode: 'futures',
            side: posSide,
            orderType,
            qty,
            price: fillPrice,
            fee: openFee,
            ts
        });

        App.utils.playSound('fill');
        App.store.scheduleSave();
        App.events.emit('trade:executed', tr);
        return {
            ok: true,
            message: `Opened ${posSide.toUpperCase()} ${leverage}x ${App.utils.formatQty(qty, symbol)} ${cfg.base} @ ${App.utils.formatPrice(fillPrice, symbol)}`
        };
    }

    /**
     * Public order entry point (Market, Limit, Stop-Limit).
     */
    function placeOrder(params) {
        const state = App.store.state;
        const acc = state.account;
        const symbol = params.symbol || state.activeSymbol;
        const cfg = App.config.MARKETS[symbol];
        const mode = params.mode || state.trading.mode;
        const side = params.side || state.trading.side;
        const orderType = params.orderType || state.trading.orderType;
        const marginMode = params.marginMode || state.trading.marginMode;
        const leverage = App.utils.clamp(Number(params.leverage || state.trading.leverage), 1, cfg.maxLeverage);
        const qty = Number(params.qty);
        const limitPrice = Number(params.limitPrice);
        const triggerPrice = Number(params.triggerPrice);
        const tp = Number(params.tp) || null;
        const sl = Number(params.sl) || null;
        const reduceOnly = Boolean(params.reduceOnly);
        const postOnly = Boolean(params.postOnly);

        if (!Number.isFinite(qty) || qty <= 0) {
            return { ok: false, error: 'Enter a valid order quantity' };
        }

        // Validate TP / SL directional sanity
        const refPrice = orderType === 'market' ? getMarketPrice(symbol) : limitPrice;
        if (mode === 'futures' && refPrice > 0) {
            if (side === 'buy') {
                if (tp && tp <= refPrice) return { ok: false, error: 'Long Take Profit must be above entry price' };
                if (sl && sl >= refPrice) return { ok: false, error: 'Long Stop Loss must be below entry price' };
            } else {
                if (tp && tp >= refPrice) return { ok: false, error: 'Short Take Profit must be below entry price' };
                if (sl && sl <= refPrice) return { ok: false, error: 'Short Stop Loss must be above entry price' };
            }
        }

        const ts = App.simulation.getSimClockSec() * 1000;

        // 1. Market Order -> Immediate execution with simulated book slippage
        if (orderType === 'market') {
            const { fillPrice } = App.orderbook.estimateExecution(symbol, side, qty);
            if (mode === 'spot') {
                return executeSpotFill({
                    symbol,
                    side,
                    qty,
                    fillPrice,
                    feeRate: App.config.FEES.taker,
                    orderType: 'market',
                    ts
                });
            }
            return executeFuturesFill({
                symbol,
                side,
                qty,
                fillPrice,
                feeRate: App.config.FEES.taker,
                leverage,
                marginMode,
                tp,
                sl,
                reduceOnly,
                orderType: 'market',
                ts
            });
        }

        // 2. Limit or Stop-Limit Order
        if (!Number.isFinite(limitPrice) || limitPrice <= 0) {
            return { ok: false, error: 'Enter a valid limit price' };
        }
        if (orderType === 'stop_limit' && (!Number.isFinite(triggerPrice) || triggerPrice <= 0)) {
            return { ok: false, error: 'Enter a valid stop trigger price' };
        }

        const marketPrice = getMarketPrice(symbol);
        const isImmediatelyMarketable = orderType === 'limit' && (
            (side === 'buy' && limitPrice >= marketPrice) ||
            (side === 'sell' && limitPrice <= marketPrice)
        );

        if (isImmediatelyMarketable) {
            if (postOnly) {
                return { ok: false, error: 'Post-Only order would execute immediately (canceled)' };
            }
            // Crosses book immediately -> fill as taker at current market price
            const { fillPrice } = App.orderbook.estimateExecution(symbol, side, qty);
            if (mode === 'spot') {
                return executeSpotFill({ symbol, side, qty, fillPrice, feeRate: App.config.FEES.taker, orderType: 'limit', ts });
            }
            return executeFuturesFill({
                symbol, side, qty, fillPrice, feeRate: App.config.FEES.taker,
                leverage, marginMode, tp, sl, reduceOnly, orderType: 'limit', ts
            });
        }

        // Reserve collateral so user cannot double-spend resting limit orders
        let reservedUsdt = 0;
        const notional = qty * limitPrice;
        const makerFee = notional * App.config.FEES.maker;

        if (mode === 'spot') {
            if (side === 'buy') {
                reservedUsdt = notional + makerFee;
                if (reservedUsdt > acc.usdtBalance + 0.01) {
                    return { ok: false, error: 'Insufficient USDT to place buy limit order' };
                }
                acc.usdtBalance = Math.max(0, acc.usdtBalance - reservedUsdt);
            } else {
                const holding = acc.spotHoldings[symbol];
                if (!holding || qty > holding.qty + 1e-8) {
                    return { ok: false, error: `Insufficient ${cfg.base} to place sell limit order` };
                }
            }
        } else if (!reduceOnly) {
            reservedUsdt = (notional / leverage) + makerFee;
            if (reservedUsdt > acc.usdtBalance + 0.01) {
                return { ok: false, error: 'Insufficient margin to place limit order' };
            }
            acc.usdtBalance = Math.max(0, acc.usdtBalance - reservedUsdt);
        }

        const order = {
            id: App.utils.uid('ord'),
            ts,
            symbol,
            mode,
            side,
            orderType,
            qty,
            limitPrice,
            triggerPrice: orderType === 'stop_limit' ? triggerPrice : null,
            triggerDirection: orderType === 'stop_limit' ? (triggerPrice >= marketPrice ? 'gte' : 'lte') : null,
            triggered: orderType === 'limit',
            leverage,
            marginMode,
            tp,
            sl,
            reduceOnly,
            reservedUsdt
        };

        acc.openOrders.unshift(order);
        App.utils.playSound('tick');
        App.store.scheduleSave();
        App.debug.info('trading', `Placed ${orderType.toUpperCase()} ${side.toUpperCase()} order on ${symbol}`, order);
        App.events.emit('orders:changed', order);

        return {
            ok: true,
            message: `${orderType === 'stop_limit' ? 'Stop-Limit' : 'Limit'} ${side.toUpperCase()} placed @ ${App.utils.formatPrice(limitPrice, symbol)}`
        };
    }

    function cancelOrder(orderId) {
        const acc = App.store.state.account;
        const idx = acc.openOrders.findIndex((o) => o.id === orderId);
        if (idx === -1) return false;
        const [removed] = acc.openOrders.splice(idx, 1);
        if (removed.reservedUsdt > 0) {
            acc.usdtBalance += removed.reservedUsdt;
        }
        App.store.scheduleSave();
        App.debug.info('trading', `Canceled order ${orderId}`);
        App.events.emit('orders:changed', { canceled: removed });
        return true;
    }

    function cancelAllOrders(symbolFilter = null) {
        const acc = App.store.state.account;
        let count = 0;
        for (let i = acc.openOrders.length - 1; i >= 0; i--) {
            const o = acc.openOrders[i];
            if (symbolFilter && o.symbol !== symbolFilter) continue;
            if (o.reservedUsdt > 0) acc.usdtBalance += o.reservedUsdt;
            acc.openOrders.splice(i, 1);
            count++;
        }
        if (count > 0) {
            App.store.scheduleSave();
            App.events.emit('orders:changed', { canceledCount: count });
        }
        return count;
    }

    function closePosition(positionId, ratio = 1.0, reason = 'Manual Close') {
        const acc = App.store.state.account;
        const pos = acc.positions.find((p) => p.id === positionId);
        if (!pos) return { ok: false, error: 'Position not found' };

        const closeQty = pos.qty * App.utils.clamp(ratio, 0.05, 1.0);
        const closeSide = pos.side === 'long' ? 'sell' : 'buy';
        const { fillPrice } = App.orderbook.estimateExecution(pos.symbol, closeSide, closeQty);

        const res = executeFuturesFill({
            symbol: pos.symbol,
            side: closeSide,
            qty: closeQty,
            fillPrice,
            feeRate: App.config.FEES.taker,
            leverage: pos.leverage,
            marginMode: pos.marginMode,
            reduceOnly: true,
            orderType: reason === 'Manual Close' ? 'market' : reason,
            ts: App.simulation.getSimClockSec() * 1000
        });
        if (res.ok && reason !== 'Manual Close') {
            App.events.emit('notification', { text: `${reason}: ${res.message}`, tone: 'info' });
        }
        return res;
    }

    function reversePosition(positionId) {
        const acc = App.store.state.account;
        const pos = acc.positions.find((p) => p.id === positionId);
        if (!pos) return { ok: false, error: 'Position not found' };

        const targetQty = pos.qty;
        const targetSide = pos.side === 'long' ? 'sell' : 'buy';
        const { symbol, leverage, marginMode } = pos;

        const closed = closePosition(positionId, 1.0, 'Reverse');
        if (!closed.ok) return closed;

        return placeOrder({
            symbol,
            mode: 'futures',
            side: targetSide,
            orderType: 'market',
            qty: targetQty,
            leverage,
            marginMode
        });
    }

    function closeAllPositions() {
        const ids = App.store.state.account.positions.map((p) => p.id);
        let closed = 0;
        ids.forEach((id) => {
            const res = closePosition(id, 1.0);
            if (res.ok) closed++;
        });
        return closed;
    }

    function updatePositionTPSL(positionId, tp, sl) {
        const pos = App.store.state.account.positions.find((p) => p.id === positionId);
        if (!pos) return { ok: false, error: 'Position not found' };
        const price = getMarketPrice(pos.symbol);

        const cleanTp = tp && Number(tp) > 0 ? Number(tp) : null;
        const cleanSl = sl && Number(sl) > 0 ? Number(sl) : null;

        if (pos.side === 'long') {
            if (cleanTp && cleanTp <= price) return { ok: false, error: 'Long TP must be above current price' };
            if (cleanSl && cleanSl >= price) return { ok: false, error: 'Long SL must be below current price' };
        } else {
            if (cleanTp && cleanTp >= price) return { ok: false, error: 'Short TP must be below current price' };
            if (cleanSl && cleanSl <= price) return { ok: false, error: 'Short SL must be above current price' };
        }

        pos.tp = cleanTp;
        pos.sl = cleanSl;
        App.store.scheduleSave();
        App.events.emit('positions:changed', pos);
        return { ok: true, message: 'TP/SL updated' };
    }

    function settleFunding() {
        const acc = App.store.state.account;
        if (!acc.positions.length) return;
        let totalFunding = 0;

        acc.positions.forEach((pos) => {
            const m = App.store.state.markets[pos.symbol];
            if (!m) return;
            const notional = pos.qty * m.markPrice;
            // Positive funding -> longs pay shorts; Negative funding -> shorts pay longs
            const flow = pos.side === 'long' ? -notional * m.fundingRate : notional * m.fundingRate;
            acc.usdtBalance = Math.max(0, acc.usdtBalance + flow);
            acc.fundingPaid += flow;
            totalFunding += flow;
        });

        if (Math.abs(totalFunding) > 0.0001) {
            App.debug.info('trading', `Funding settled: ${App.utils.formatSigned(totalFunding, 4)} USDT`);
            App.events.emit('notification', {
                text: `Perp Funding Settled: ${App.utils.formatSigned(totalFunding, 2)} USDT`,
                tone: totalFunding >= 0 ? 'buy' : 'sell'
            });
            App.store.scheduleSave();
        }
    }

    /**
     * Runs on every simulation tick:
     * 1. Matches resting Limit & Stop-Limit orders
     * 2. Evaluates position TP / SL triggers
     * 3. Checks Isolated & Cross liquidations
     * 4. Samples equity curve & drawdown stats
     */
    function onMarketTick(tsMs) {
        const state = App.store.state;
        const acc = state.account;

        // 1. Evaluate pending open orders
        for (let i = acc.openOrders.length - 1; i >= 0; i--) {
            const ord = acc.openOrders[i];
            const market = state.markets[ord.symbol];
            if (!market) continue;
            const bar = market.baseBars[market.baseBars.length - 1];
            const hi = bar ? bar.high : market.price;
            const lo = bar ? bar.low : market.price;

            // Step A: Stop-Limit activation check
            if (!ord.triggered && ord.orderType === 'stop_limit') {
                const hit = ord.triggerDirection === 'gte'
                    ? hi >= ord.triggerPrice
                    : lo <= ord.triggerPrice;
                if (hit) {
                    ord.triggered = true;
                    App.events.emit('notification', {
                        text: `Stop triggered on ${ord.symbol} @ ${App.utils.formatPrice(ord.triggerPrice, ord.symbol)}`,
                        tone: 'info'
                    });
                } else {
                    continue;
                }
            }

            // Step B: Limit execution check
            const filled = ord.side === 'buy'
                ? lo <= ord.limitPrice
                : hi >= ord.limitPrice;

            if (filled) {
                acc.openOrders.splice(i, 1);
                if (ord.reservedUsdt > 0) acc.usdtBalance += ord.reservedUsdt;

                const execRes = ord.mode === 'spot'
                    ? executeSpotFill({
                        symbol: ord.symbol,
                        side: ord.side,
                        qty: ord.qty,
                        fillPrice: ord.limitPrice,
                        feeRate: App.config.FEES.maker,
                        orderType: ord.orderType,
                        ts: tsMs
                    })
                    : executeFuturesFill({
                        symbol: ord.symbol,
                        side: ord.side,
                        qty: ord.qty,
                        fillPrice: ord.limitPrice,
                        feeRate: App.config.FEES.maker,
                        leverage: ord.leverage,
                        marginMode: ord.marginMode,
                        tp: ord.tp,
                        sl: ord.sl,
                        reduceOnly: ord.reduceOnly,
                        orderType: ord.orderType,
                        ts: tsMs
                    });

                App.events.emit('notification', {
                    text: execRes.ok ? `Limit Filled: ${execRes.message}` : `Order Failed: ${execRes.error}`,
                    tone: execRes.ok ? (ord.side === 'buy' ? 'buy' : 'sell') : 'sell'
                });
                App.events.emit('orders:changed');
            }
        }

        // 2. Evaluate position TP / SL and Liquidations
        for (let i = acc.positions.length - 1; i >= 0; i--) {
            const pos = acc.positions[i];
            const market = state.markets[pos.symbol];
            if (!market) continue;
            const bar = market.baseBars[market.baseBars.length - 1];
            const hi = bar ? bar.high : market.price;
            const lo = bar ? bar.low : market.price;

            // Keep cross liq price synced to live wallet balance
            if (pos.marginMode === 'cross') {
                pos.liquidationPrice = calcLiquidationPrice(
                    pos.side, pos.entryPrice, pos.qty, pos.margin, 'cross', acc.usdtBalance
                );
            }

            // Liquidation check
            const hitLiq = pos.side === 'long'
                ? lo <= pos.liquidationPrice
                : hi >= pos.liquidationPrice;

            if (hitLiq) {
                const loss = pos.marginMode === 'cross'
                    ? (pos.margin + acc.usdtBalance)
                    : pos.margin;
                if (pos.marginMode === 'cross') acc.usdtBalance = 0;

                acc.realizedPnl -= loss;
                acc.positions.splice(i, 1);

                const tr = recordTrade({
                    symbol: pos.symbol,
                    mode: 'futures',
                    side: 'liquidated',
                    orderType: 'liquidation',
                    qty: pos.qty,
                    price: pos.liquidationPrice,
                    fee: 0,
                    pnl: -loss,
                    roiPct: -100,
                    ts: tsMs
                });
                App.utils.playSound('liquidated');
                App.store.scheduleSave();
                App.debug.warn('trading', `LIQUIDATED ${pos.symbol} ${pos.side}`, tr);
                App.events.emit('trade:executed', tr);
                App.events.emit('notification', {
                    text: `LIQUIDATED ${pos.symbol} ${pos.side.toUpperCase()} @ ${App.utils.formatPrice(pos.liquidationPrice, pos.symbol)} (-${App.utils.formatNum(loss)} USDT)`,
                    tone: 'sell'
                });
                continue;
            }

            // Take Profit check
            if (pos.tp) {
                const hitTp = pos.side === 'long' ? hi >= pos.tp : lo <= pos.tp;
                if (hitTp) {
                    closePosition(pos.id, 1.0, 'Take Profit');
                    continue;
                }
            }

            // Stop Loss check
            if (pos.sl) {
                const hitSl = pos.side === 'long' ? lo <= pos.sl : hi >= pos.sl;
                if (hitSl) {
                    closePosition(pos.id, 1.0, 'Stop Loss');
                    continue;
                }
            }
        }

        // 3. Record Equity Curve snapshot every 3 ticks
        equityTickCounter++;
        if (equityTickCounter >= 3) {
            equityTickCounter = 0;
            const summary = getPortfolioSummary();
            if (summary.totalEquity > acc.peakEquity) {
                acc.peakEquity = summary.totalEquity;
            }
            const ddPct = acc.peakEquity > 0
                ? ((acc.peakEquity - summary.totalEquity) / acc.peakEquity) * 100
                : 0;
            if (ddPct > acc.maxDrawdownPct) {
                acc.maxDrawdownPct = ddPct;
            }
            acc.equityHistory.push({ ts: tsMs, equity: summary.totalEquity });
            if (acc.equityHistory.length > 300) acc.equityHistory.shift();
        }
    }

    function getAnalytics() {
        const acc = App.store.state.account;
        const closedTrades = acc.tradeHistory.filter((t) => t.pnl !== null && t.pnl !== undefined);
        const wins = closedTrades.filter((t) => t.pnl > 0);
        const losses = closedTrades.filter((t) => t.pnl < 0);

        const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
        const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
        const winRate = closedTrades.length > 0 ? (wins.length / closedTrades.length) * 100 : 0;
        const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 99.9 : 0);
        const avgWin = wins.length > 0 ? grossProfit / wins.length : 0;
        const avgLoss = losses.length > 0 ? -grossLoss / losses.length : 0;
        const bestTrade = closedTrades.length > 0 ? Math.max(...closedTrades.map((t) => t.pnl)) : 0;
        const worstTrade = closedTrades.length > 0 ? Math.min(...closedTrades.map((t) => t.pnl)) : 0;

        return {
            totalTrades: acc.tradeHistory.length,
            closedCount: closedTrades.length,
            wins: wins.length,
            losses: losses.length,
            winRate,
            profitFactor,
            avgWin,
            avgLoss,
            bestTrade,
            worstTrade,
            realizedPnl: acc.realizedPnl,
            totalFeesPaid: acc.totalFeesPaid,
            fundingPaid: acc.fundingPaid,
            maxDrawdownPct: acc.maxDrawdownPct
        };
    }

    App.register('trading', {
        getPortfolioSummary,
        calcPositionPnl,
        previewOrder,
        placeOrder,
        cancelOrder,
        cancelAllOrders,
        closePosition,
        reversePosition,
        closeAllPositions,
        updatePositionTPSL,
        settleFunding,
        onMarketTick,
        getAnalytics
    });
})(window.CryptoSim);
