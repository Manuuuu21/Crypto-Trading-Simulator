/**
 * @module chart
 * High-DPI HTML5 Canvas Charting Engine:
 * - Multi-pane layout: Main Price+Volume pane + optional RSI(14) & MACD(12,26,9) sub-panes
 * - Chart types: Candles, Area/Line
 * - Technical Indicators: EMA(9), EMA(21), SMA(50), Bollinger Bands, VWAP, RSI, MACD
 * - Live Trade Overlays: Spot Avg, Futures Entry + PnL, Liq, TP, SL, Pending Orders, Trade Markers
 * - Pro Drawing Tools: Trendline, Horizontal Level, Fibonacci Retracement, Zone Rect, Price Ruler, Text
 * - Also includes Equity Curve mini-canvas renderer for the Analytics tab
 */
(function (App) {
    'use strict';

    const RIGHT_AXIS_W = 74;
    const TIME_AXIS_H = 22;

    let canvas = null;
    let ctx = null;
    let container = null;

    let visibleCount = 95;
    let rightOffsetBars = 6; // Right margin space ahead of live candle
    let panBars = 0;         // How many bars panned backward into history

    let isPanning = false;
    let panStartX = 0;
    let panStartOffset = 0;

    let hoverX = null;
    let hoverY = null;
    let hoverIdx = null;

    let isDrawing = false;
    let drawStart = null;   // { ts, price, x, y }
    let drawCurrent = null; // { ts, price, x, y }
    let pendingTextPoint = null;

    let lastTouchDist = 0;
    let lastLayout = null;
    let lastCandles = [];

    function init(canvasEl, containerEl) {
        canvas = canvasEl;
        container = containerEl;
        ctx = canvas.getContext('2d');

        bindEvents();
        resize();
        App.debug.info('chart', 'High-DPI chart engine initialized');
    }

    function resize() {
        if (!canvas || !container) return;
        const rect = container.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) return;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(rect.width * dpr);
        canvas.height = Math.round(rect.height * dpr);
        canvas.style.width = `${rect.width}px`;
        canvas.style.height = `${rect.height}px`;
        render();
    }

    function resetView() {
        visibleCount = 95;
        panBars = 0;
        render();
    }

    function zoomBy(factor) {
        const total = Math.max(20, lastCandles.length);
        visibleCount = App.utils.clamp(visibleCount * factor, 16, Math.min(350, total + 10));
        render();
    }

    function jumpToLatest() {
        panBars = 0;
        render();
    }

    function setTool(tool) {
        const cur = App.store.state.chart.activeTool;
        App.store.state.chart.activeTool = (cur === tool && tool !== 'cursor') ? 'cursor' : tool;
        isDrawing = false;
        drawStart = null;
        drawCurrent = null;
        if (canvas) {
            canvas.style.cursor = App.store.state.chart.activeTool === 'cursor' ? 'crosshair' : 'crosshair';
        }
        App.events.emit('chart:tool', App.store.state.chart.activeTool);
        render();
    }

    function undoDrawing() {
        const list = App.store.getDrawings();
        if (list.length > 0) {
            list.pop();
            App.store.scheduleSave();
            render();
        }
    }

    function clearDrawings() {
        const sym = App.store.state.activeSymbol;
        App.store.state.chart.drawingsBySymbol[sym] = [];
        App.store.scheduleSave();
        render();
    }

    function confirmTextDrawing(text) {
        if (text && text.trim() && pendingTextPoint) {
            const list = App.store.getDrawings();
            list.push({
                id: App.utils.uid('drw'),
                type: 'text',
                ts: pendingTextPoint.ts,
                price: pendingTextPoint.price,
                text: text.trim()
            });
            App.store.scheduleSave();
            render();
        }
        pendingTextPoint = null;
        setTool('cursor');
    }

    function getThemeColors() {
        const isLight = document.body.classList.contains('light-mode');
        return {
            isLight,
            bg: isLight ? '#ffffff' : '#181a20',
            grid: isLight ? 'rgba(30, 35, 41, 0.06)' : 'rgba(132, 142, 156, 0.08)',
            axisLine: isLight ? '#eaecef' : '#2b3139',
            axisText: isLight ? '#707a8a' : '#848e9c',
            crosshair: isLight ? 'rgba(30, 35, 41, 0.4)' : 'rgba(132, 142, 156, 0.6)',
            tagBg: isLight ? '#474d57' : '#2b3139',
            tagText: '#eaecef',
            buy: isLight ? '#03a66d' : '#0ecb81',
            sell: isLight ? '#cf304a' : '#f6465d',
            buySoft: isLight ? 'rgba(3, 166, 109, 0.24)' : 'rgba(14, 203, 129, 0.28)',
            sellSoft: isLight ? 'rgba(207, 48, 74, 0.24)' : 'rgba(246, 70, 93, 0.28)',
            accent: '#f0b90b',
            ema9: '#f0b90b',
            ema21: '#eb40b5',
            sma50: '#b385f8',
            vwap: '#38bdf8',
            bbLine: 'rgba(59, 130, 246, 0.55)',
            bbFill: 'rgba(59, 130, 246, 0.07)'
        };
    }

    function computeLayout(w, h, candles, indicators) {
        const plotW = Math.max(60, w - RIGHT_AXIS_W);
        const totalAvailH = Math.max(100, h - TIME_AXIS_H);

        const showRsi = Boolean(indicators.rsi);
        const showMacd = Boolean(indicators.macd);
        const subCount = (showRsi ? 1 : 0) + (showMacd ? 1 : 0);
        const subPaneH = subCount > 0 ? Math.min(92, Math.floor(totalAvailH * (subCount === 2 ? 0.17 : 0.22))) : 0;
        const mainH = totalAvailH - (subPaneH * subCount);

        const maxPan = Math.max(0, candles.length - Math.floor(visibleCount * 0.5));
        panBars = App.utils.clamp(panBars, 0, maxPan);

        // Window math: endFloat can exceed candles.length - 1 to leave rightOffsetBars margin
        const endFloat = (candles.length - 1) + rightOffsetBars - panBars;
        const startFloat = endFloat - visibleCount;

        const startIdx = Math.max(0, Math.floor(startFloat));
        const endIdx = Math.min(candles.length - 1, Math.ceil(endFloat));

        let minP = Infinity;
        let maxP = -Infinity;
        for (let i = startIdx; i <= endIdx; i++) {
            const c = candles[i];
            if (c.low < minP) minP = c.low;
            if (c.high > maxP) maxP = c.high;
        }
        if (!Number.isFinite(minP) || !Number.isFinite(maxP)) {
            const m = App.store.getActiveMarket();
            minP = m ? m.price * 0.99 : 1;
            maxP = m ? m.price * 1.01 : 2;
        }

        const rawRange = Math.max(maxP - minP, maxP * 0.004);
        const padTop = rawRange * 0.12;
        const padBot = rawRange * 0.24; // Extra room for volume bars at bottom
        const minPrice = minP - padBot;
        const maxPrice = maxP + padTop;
        const priceRange = Math.max(maxPrice - minPrice, 1e-8);

        const mainTop = 10;
        const mainPlotH = Math.max(40, mainH - mainTop - 8);

        const panes = {
            main: { top: mainTop, bottom: mainH, height: mainPlotH },
            rsi: null,
            macd: null
        };
        let cursorY = mainH;
        if (showRsi) {
            panes.rsi = { top: cursorY, bottom: cursorY + subPaneH, height: subPaneH };
            cursorY += subPaneH;
        }
        if (showMacd) {
            panes.macd = { top: cursorY, bottom: cursorY + subPaneH, height: subPaneH };
            cursorY += subPaneH;
        }

        const barWidth = plotW / visibleCount;

        return {
            w,
            h,
            plotW,
            totalAvailH,
            startFloat,
            endFloat,
            startIdx,
            endIdx,
            barWidth,
            minPrice,
            maxPrice,
            priceRange,
            panes
        };
    }

    function idxToX(idx, L) {
        return (idx - L.startFloat) * L.barWidth;
    }

    function xToIdx(x, L) {
        return Math.round(L.startFloat + (x / L.barWidth));
    }

    function priceToY(price, L) {
        const ratio = (price - L.minPrice) / L.priceRange;
        return L.panes.main.top + (1 - ratio) * L.panes.main.height;
    }

    function yToPrice(y, L) {
        const ratio = 1 - ((y - L.panes.main.top) / L.panes.main.height);
        return L.minPrice + ratio * L.priceRange;
    }

    function tsToX(ts, candles, L) {
        if (!candles.length) return 0;
        const tfMs = App.store.state.chart.timeframe * 1000;
        const firstTs = candles[0].ts;
        const approxIdx = (ts - firstTs) / tfMs;
        return idxToX(approxIdx, L);
    }

    function xToTs(x, candles, L) {
        if (!candles.length) return Date.now();
        const tfMs = App.store.state.chart.timeframe * 1000;
        const floatIdx = L.startFloat + (x / L.barWidth);
        return candles[0].ts + floatIdx * tfMs;
    }

    function render() {
        if (!canvas || !ctx) return;
        const t0 = performance.now();

        const state = App.store.state;
        const symbol = state.activeSymbol;
        const tf = state.chart.timeframe;
        const candles = App.simulation.getCandles(symbol, tf);
        if (!candles.length) return;
        lastCandles = candles;

        const dpr = window.devicePixelRatio || 1;
        const w = canvas.width / dpr;
        const h = canvas.height / dpr;
        if (w < 20 || h < 20) return;

        const colors = getThemeColors();
        const inds = state.chart.indicators;
        const L = computeLayout(w, h, candles, inds);
        lastLayout = L;

        ctx.save();
        ctx.scale(dpr, dpr);

        // Background
        ctx.fillStyle = colors.bg;
        ctx.fillRect(0, 0, w, h);

        // 1. Grid & Price Axis
        drawGridAndAxes(L, candles, colors, symbol);

        // Clip main plot area for candles & indicators
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, L.plotW, L.panes.main.bottom);
        ctx.clip();

        // 2. Volume Bars
        drawVolumeBars(L, candles, colors);

        // 3. Price Series (Candles / Area)
        drawPriceSeries(L, candles, state.chart.chartType, colors);

        // 4. Overlay Indicators (BB, EMA9, EMA21, SMA50, VWAP)
        const indReadout = drawOverlayIndicators(L, candles, inds, colors);

        // 5. Executed Trade Markers on Candles
        drawTradeMarkers(L, candles, symbol, colors);

        // 6. User Drawings & In-Progress Drawing
        drawUserAnnotations(L, candles, symbol, colors);

        // 7. Live Position Lines (Entry, Liq, TP, SL) & Open Limit Orders
        drawPositionAndOrderLines(L, symbol, colors);

        // 8. Live Current Price Dashed Line
        const market = state.markets[symbol];
        if (market) {
            const liveY = priceToY(market.price, L);
            const up = market.price >= market.prevPrice;
            ctx.save();
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = up ? 'rgba(14, 203, 129, 0.55)' : 'rgba(246, 70, 93, 0.55)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, liveY);
            ctx.lineTo(L.plotW, liveY);
            ctx.stroke();
            ctx.restore();
        }

        ctx.restore(); // End main plot clip

        // 9. Sub-panes: RSI & MACD
        let lastRsiVal = null;
        let lastMacdObj = null;
        if (L.panes.rsi) {
            lastRsiVal = drawRsiPane(L, candles, colors);
        }
        if (L.panes.macd) {
            lastMacdObj = drawMacdPane(L, candles, colors);
        }

        // 10. Right Axis Live Price Tag + Candle Countdown
        if (market) {
            drawLivePriceTag(L, market, symbol, tf, colors);
        }

        // 11. Crosshair & Hover Axis Tags
        if (hoverX !== null && hoverY !== null && hoverX <= L.plotW && hoverY <= L.totalAvailH) {
            drawCrosshair(L, candles, symbol, colors);
        }

        ctx.restore();

        // Update Top-Left OHLCV Legend DOM
        updateLegendDOM(candles, symbol, indReadout, lastRsiVal, lastMacdObj);

        App.debug.perf.lastChartMs = performance.now() - t0;
    }

    function drawGridAndAxes(L, candles, colors, symbol) {
        const steps = 6;
        ctx.strokeStyle = colors.grid;
        ctx.lineWidth = 1;

        // Horizontal gridlines & right price ticks
        ctx.font = '10px IBM Plex Sans, Arial, sans-serif';
        ctx.fillStyle = colors.axisText;
        ctx.textAlign = 'left';

        for (let i = 0; i <= steps; i++) {
            const price = L.minPrice + (L.priceRange / steps) * i;
            const y = Math.round(priceToY(price, L)) + 0.5;
            if (y < 6 || y > L.panes.main.bottom - 4) continue;

            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(L.plotW, y);
            ctx.stroke();

            ctx.fillText(App.utils.formatPrice(price, symbol), L.plotW + 6, y + 3);
        }

        // Vertical gridlines & Time Axis labels
        const desiredVLines = Math.max(4, Math.floor(L.plotW / 120));
        const barStep = Math.max(1, Math.round(visibleCount / desiredVLines));
        const firstGridIdx = Math.ceil(L.startIdx / barStep) * barStep;

        ctx.textAlign = 'center';
        for (let idx = firstGridIdx; idx <= L.endIdx; idx += barStep) {
            const x = Math.round(idxToX(idx, L)) + 0.5;
            if (x < 24 || x > L.plotW - 24) continue;

            ctx.strokeStyle = colors.grid;
            ctx.beginPath();
            ctx.moveTo(x, 0);
            ctx.lineTo(x, L.totalAvailH);
            ctx.stroke();

            if (candles[idx]) {
                ctx.fillStyle = colors.axisText;
                ctx.fillText(App.utils.formatTime(candles[idx].ts), x, L.totalAvailH + 14);
            }
        }

        // Axis separator lines
        ctx.strokeStyle = colors.axisLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(L.plotW + 0.5, 0);
        ctx.lineTo(L.plotW + 0.5, L.h);
        ctx.moveTo(0, L.totalAvailH + 0.5);
        ctx.lineTo(L.w, L.totalAvailH + 0.5);
        ctx.stroke();
    }

    function drawVolumeBars(L, candles, colors) {
        let maxVol = 0.0001;
        for (let i = L.startIdx; i <= L.endIdx; i++) {
            if (candles[i].volume > maxVol) maxVol = candles[i].volume;
        }
        const volMaxH = L.panes.main.height * 0.17;
        const baseY = L.panes.main.bottom;
        const barW = Math.max(1, Math.floor(L.barWidth * 0.72));

        for (let i = L.startIdx; i <= L.endIdx; i++) {
            const c = candles[i];
            const x = Math.round(idxToX(i, L));
            const h = (c.volume / maxVol) * volMaxH;
            ctx.fillStyle = c.close >= c.open ? colors.buySoft : colors.sellSoft;
            ctx.fillRect(x - Math.floor(barW / 2), baseY - h, barW, h);
        }
    }

    function drawPriceSeries(L, candles, chartType, colors) {
        if (chartType === 'area') {
            ctx.beginPath();
            let started = false;
            let firstX = 0;
            let lastX = 0;
            for (let i = L.startIdx; i <= L.endIdx; i++) {
                const x = idxToX(i, L);
                const y = priceToY(candles[i].close, L);
                if (!started) {
                    ctx.moveTo(x, y);
                    firstX = x;
                    started = true;
                } else {
                    ctx.lineTo(x, y);
                }
                lastX = x;
            }
            ctx.strokeStyle = colors.accent;
            ctx.lineWidth = 1.8;
            ctx.stroke();

            if (started) {
                ctx.lineTo(lastX, L.panes.main.bottom);
                ctx.lineTo(firstX, L.panes.main.bottom);
                ctx.closePath();
                const grad = ctx.createLinearGradient(0, L.panes.main.top, 0, L.panes.main.bottom);
                grad.addColorStop(0, 'rgba(243, 186, 47, 0.25)');
                grad.addColorStop(1, 'rgba(243, 186, 47, 0.0)');
                ctx.fillStyle = grad;
                ctx.fill();
            }
            return;
        }

        const bodyW = Math.max(1, Math.floor(L.barWidth * 0.74));
        const halfW = Math.floor(bodyW / 2);

        for (let i = L.startIdx; i <= L.endIdx; i++) {
            const c = candles[i];
            const x = Math.round(idxToX(i, L));
            const isUp = c.close >= c.open;
            const col = isUp ? colors.buy : colors.sell;

            const yHigh = Math.round(priceToY(c.high, L));
            const yLow = Math.round(priceToY(c.low, L));
            const yOpen = Math.round(priceToY(c.open, L));
            const yClose = Math.round(priceToY(c.close, L));
            const yTop = Math.min(yOpen, yClose);
            const bodyH = Math.max(1, Math.abs(yClose - yOpen));

            // Wick
            ctx.strokeStyle = col;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x + 0.5, yHigh);
            ctx.lineTo(x + 0.5, yLow);
            ctx.stroke();

            // Body
            ctx.fillStyle = col;
            ctx.fillRect(x - halfW, yTop, bodyW, bodyH);
        }
    }

    function drawLineSeries(L, values, color, lineWidth = 1.4, dashed = false) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = lineWidth;
        if (dashed) ctx.setLineDash([4, 3]);
        ctx.beginPath();
        let drawing = false;
        for (let i = L.startIdx; i <= L.endIdx; i++) {
            const v = values[i];
            if (v === null || v === undefined) {
                drawing = false;
                continue;
            }
            const x = idxToX(i, L);
            const y = priceToY(v, L);
            if (!drawing) {
                ctx.moveTo(x, y);
                drawing = true;
            } else {
                ctx.lineTo(x, y);
            }
        }
        ctx.stroke();
        ctx.restore();
    }

    function drawOverlayIndicators(L, candles, inds, colors) {
        const readout = {};
        const refIdx = (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length)
            ? hoverIdx
            : candles.length - 1;

        if (inds.bb) {
            const bb = App.indicators.calcBollingerBands(candles, 20, 2);
            // Shaded channel
            const upperPts = [];
            const lowerPts = [];
            for (let i = L.startIdx; i <= L.endIdx; i++) {
                if (bb.upper[i] !== null && bb.lower[i] !== null) {
                    upperPts.push({ x: idxToX(i, L), y: priceToY(bb.upper[i], L) });
                    lowerPts.push({ x: idxToX(i, L), y: priceToY(bb.lower[i], L) });
                }
            }
            if (upperPts.length > 1) {
                ctx.beginPath();
                ctx.moveTo(upperPts[0].x, upperPts[0].y);
                upperPts.forEach((p) => ctx.lineTo(p.x, p.y));
                for (let k = lowerPts.length - 1; k >= 0; k--) ctx.lineTo(lowerPts[k].x, lowerPts[k].y);
                ctx.closePath();
                ctx.fillStyle = colors.bbFill;
                ctx.fill();
            }
            drawLineSeries(L, bb.upper, colors.bbLine, 1);
            drawLineSeries(L, bb.middle, 'rgba(59, 130, 246, 0.35)', 1, true);
            drawLineSeries(L, bb.lower, colors.bbLine, 1);
            readout.bb = bb.middle[refIdx];
        }

        if (inds.ema9) {
            const ema9 = App.indicators.calcEMA(candles, 9);
            drawLineSeries(L, ema9, colors.ema9, 1.4);
            readout.ema9 = ema9[refIdx];
        }
        if (inds.ema21) {
            const ema21 = App.indicators.calcEMA(candles, 21);
            drawLineSeries(L, ema21, colors.ema21, 1.4);
            readout.ema21 = ema21[refIdx];
        }
        if (inds.sma50) {
            const sma50 = App.indicators.calcSMA(candles, 50);
            drawLineSeries(L, sma50, colors.sma50, 1.4);
            readout.sma50 = sma50[refIdx];
        }
        if (inds.vwap) {
            const vwap = App.indicators.calcVWAP(candles);
            drawLineSeries(L, vwap, colors.vwap, 1.3, true);
            readout.vwap = vwap[refIdx];
        }
        return readout;
    }

    function drawTradeMarkers(L, candles, symbol, colors) {
        const trades = App.store.state.account.tradeHistory;
        if (!trades.length || !candles.length) return;
        const firstTs = candles[L.startIdx]?.ts || 0;
        const lastTs = candles[L.endIdx]?.ts + App.store.state.chart.timeframe * 1000;

        for (let i = 0; i < trades.length; i++) {
            const t = trades[i];
            if (t.symbol !== symbol) continue;
            if (t.ts < firstTs || t.ts > lastTs) continue;

            const x = tsToX(t.ts, candles, L);
            const y = priceToY(t.price, L);
            const isBuySide = t.side === 'buy' || t.side === 'long' || t.side === 'close short';

            ctx.save();
            ctx.fillStyle = t.side === 'liquidated' ? '#f59e0b' : (isBuySide ? colors.buy : colors.sell);
            ctx.beginPath();
            if (isBuySide) {
                ctx.moveTo(x, y + 6);
                ctx.lineTo(x - 5, y + 14);
                ctx.lineTo(x + 5, y + 14);
            } else {
                ctx.moveTo(x, y - 6);
                ctx.lineTo(x - 5, y - 14);
                ctx.lineTo(x + 5, y - 14);
            }
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }
    }

    function drawHorizontalTagLine(L, price, label, color, dashed = true) {
        const y = priceToY(price, L);
        if (y < L.panes.main.top - 4 || y > L.panes.main.bottom + 4) return;
        ctx.save();
        if (dashed) ctx.setLineDash([5, 4]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(L.plotW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = 'bold 9.5px IBM Plex Sans, Arial, sans-serif';
        const textW = ctx.measureText(label).width + 10;
        const badgeX = L.plotW - textW - 6;
        const badgeY = y - 15;
        ctx.fillStyle = color;
        ctx.fillRect(badgeX, badgeY, textW, 14);
        ctx.fillStyle = '#090c10';
        ctx.textAlign = 'left';
        ctx.fillText(label, badgeX + 5, badgeY + 10);
        ctx.restore();
    }

    function drawPositionAndOrderLines(L, symbol, colors) {
        const acc = App.store.state.account;

        // Spot average entry line
        const spot = acc.spotHoldings[symbol];
        if (spot && spot.qty > 0) {
            drawHorizontalTagLine(L, spot.avgEntry, `SPOT AVG ${App.utils.formatPrice(spot.avgEntry, symbol)}`, colors.accent, true);
        }

        // Futures position lines
        acc.positions.filter((p) => p.symbol === symbol).forEach((pos) => {
            const pnl = App.trading.calcPositionPnl(pos);
            const tagColor = pos.side === 'long' ? colors.buy : colors.sell;
            const entryLbl = `${pos.side.toUpperCase()} ${pos.leverage}x  ${App.utils.formatSigned(pnl)} USDT`;
            drawHorizontalTagLine(L, pos.entryPrice, entryLbl, tagColor, false);

            if (pos.liquidationPrice > 0) {
                drawHorizontalTagLine(L, pos.liquidationPrice, `LIQ ${App.utils.formatPrice(pos.liquidationPrice, symbol)}`, '#f59e0b', true);
            }
            if (pos.tp) {
                drawHorizontalTagLine(L, pos.tp, `TP ${App.utils.formatPrice(pos.tp, symbol)}`, '#10b981', true);
            }
            if (pos.sl) {
                drawHorizontalTagLine(L, pos.sl, `SL ${App.utils.formatPrice(pos.sl, symbol)}`, '#ef4444', true);
            }
        });

        // Open pending limit/stop orders
        acc.openOrders.filter((o) => o.symbol === symbol).forEach((ord) => {
            const col = ord.side === 'buy' ? '#38bdf8' : '#fb7185';
            const prefix = ord.orderType === 'stop_limit' ? 'STOP-LMT' : 'LIMIT';
            drawHorizontalTagLine(
                L,
                ord.limitPrice,
                `${prefix} ${ord.side.toUpperCase()} ${App.utils.formatQty(ord.qty, symbol)}`,
                col,
                true
            );
        });
    }

    function renderSingleDrawing(d, L, candles, symbol, colors, isPreview = false) {
        ctx.save();
        ctx.strokeStyle = isPreview ? 'rgba(243, 186, 47, 0.7)' : colors.accent;
        ctx.lineWidth = 1.6;
        if (isPreview) ctx.setLineDash([4, 4]);

        if (d.type === 'hline') {
            const y = priceToY(d.price, L);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(L.plotW, y);
            ctx.stroke();
            ctx.fillStyle = colors.accent;
            ctx.font = 'bold 9.5px IBM Plex Sans, Arial, sans-serif';
            ctx.fillText(App.utils.formatPrice(d.price, symbol), 8, y - 4);
        } else if (d.type === 'line') {
            const x1 = tsToX(d.startTs, candles, L);
            const y1 = priceToY(d.startPrice, L);
            const x2 = tsToX(d.endTs, candles, L);
            const y2 = priceToY(d.endPrice, L);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            // Endpoints
            ctx.fillStyle = colors.accent;
            ctx.beginPath(); ctx.arc(x1, y1, 3, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.arc(x2, y2, 3, 0, Math.PI * 2); ctx.fill();
        } else if (d.type === 'rect') {
            const x1 = tsToX(d.startTs, candles, L);
            const y1 = priceToY(d.startPrice, L);
            const x2 = tsToX(d.endTs, candles, L);
            const y2 = priceToY(d.endPrice, L);
            ctx.fillStyle = 'rgba(243, 186, 47, 0.11)';
            ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
            ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
        } else if (d.type === 'fib') {
            const x1 = tsToX(d.startTs, candles, L);
            const x2 = tsToX(d.endTs, candles, L);
            const leftX = Math.min(x1, x2);
            const rightX = Math.max(x1, x2, leftX + 60);
            const diff = d.endPrice - d.startPrice;
            const fibLevels = [
                { r: 0, col: '#94a3b8' },
                { r: 0.236, col: '#f87171' },
                { r: 0.382, col: '#fbbf24' },
                { r: 0.5, col: '#34d399' },
                { r: 0.618, col: '#38bdf8' },
                { r: 0.786, col: '#a78bfa' },
                { r: 1, col: '#94a3b8' }
            ];
            ctx.font = '9.5px IBM Plex Sans, Arial, sans-serif';
            fibLevels.forEach((lv) => {
                const p = d.startPrice + diff * lv.r;
                const y = priceToY(p, L);
                ctx.strokeStyle = lv.col;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(leftX, y);
                ctx.lineTo(rightX, y);
                ctx.stroke();
                ctx.fillStyle = lv.col;
                ctx.textAlign = 'left';
                ctx.fillText(`${(lv.r * 100).toFixed(1)}% (${App.utils.formatPrice(p, symbol)})`, leftX + 4, y - 3);
            });
        } else if (d.type === 'measure') {
            const x1 = tsToX(d.startTs, candles, L);
            const y1 = priceToY(d.startPrice, L);
            const x2 = tsToX(d.endTs, candles, L);
            const y2 = priceToY(d.endPrice, L);
            const delta = d.endPrice - d.startPrice;
            const pct = d.startPrice > 0 ? (delta / d.startPrice) * 100 : 0;
            const bars = Math.max(1, Math.round(Math.abs(d.endTs - d.startTs) / (App.store.state.chart.timeframe * 1000)));
            const isPos = delta >= 0;
            ctx.fillStyle = isPos ? 'rgba(14, 203, 129, 0.16)' : 'rgba(246, 70, 93, 0.16)';
            ctx.strokeStyle = isPos ? colors.buy : colors.sell;
            ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
            ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

            const label = `${App.utils.formatSigned(delta, App.config.MARKETS[symbol].priceDecimals)} (${App.utils.formatSigned(pct)}%) · ${bars} bars`;
            ctx.font = 'bold 10px IBM Plex Sans, Arial, sans-serif';
            const tw = ctx.measureText(label).width + 12;
            const bx = (x1 + x2) / 2 - tw / 2;
            const by = Math.min(y1, y2) - 22;
            ctx.fillStyle = isPos ? colors.buy : colors.sell;
            ctx.fillRect(bx, by, tw, 18);
            ctx.fillStyle = '#090c10';
            ctx.textAlign = 'center';
            ctx.fillText(label, (x1 + x2) / 2, by + 12);
        } else if (d.type === 'text') {
            const x = tsToX(d.ts, candles, L);
            const y = priceToY(d.price, L);
            ctx.font = 'bold 11px IBM Plex Sans, Arial, sans-serif';
            const tw = ctx.measureText(d.text).width + 10;
            ctx.fillStyle = 'rgba(243, 186, 47, 0.18)';
            ctx.fillRect(x - 4, y - 13, tw, 18);
            ctx.strokeRect(x - 4, y - 13, tw, 18);
            ctx.fillStyle = colors.accent;
            ctx.textAlign = 'left';
            ctx.fillText(d.text, x + 1, y);
        }

        ctx.restore();
    }

    function drawUserAnnotations(L, candles, symbol, colors) {
        const drawings = App.store.getDrawings(symbol);
        drawings.forEach((d) => renderSingleDrawing(d, L, candles, symbol, colors, false));

        if (isDrawing && drawStart && drawCurrent) {
            const tool = App.store.state.chart.activeTool;
            renderSingleDrawing({
                type: tool,
                startTs: drawStart.ts,
                startPrice: drawStart.price,
                endTs: drawCurrent.ts,
                endPrice: drawCurrent.price
            }, L, candles, symbol, colors, true);
        }
    }

    function drawRsiPane(L, candles, colors) {
        const pane = L.panes.rsi;
        const rsi = App.indicators.calcRSI(candles, 14);
        const pad = 10;
        const plotH = pane.height - pad * 2;
        const valToY = (v) => pane.top + pad + (1 - v / 100) * plotH;

        // Top separator
        ctx.strokeStyle = colors.axisLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, pane.top + 0.5);
        ctx.lineTo(L.w, pane.top + 0.5);
        ctx.stroke();

        // 70-30 shaded zone
        const y70 = valToY(70);
        const y30 = valToY(30);
        ctx.fillStyle = 'rgba(168, 85, 247, 0.08)';
        ctx.fillRect(0, y70, L.plotW, y30 - y70);

        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(168, 85, 247, 0.35)';
        [70, 50, 30].forEach((lvl) => {
            const y = valToY(lvl);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(L.plotW, y);
            ctx.stroke();
        });
        ctx.restore();

        // Right axis labels
        ctx.fillStyle = colors.axisText;
        ctx.font = '9px IBM Plex Sans, Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText('70', L.plotW + 6, y70 + 3);
        ctx.fillText('30', L.plotW + 6, y30 + 3);

        // RSI Curve
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, pane.top, L.plotW, pane.height);
        ctx.clip();

        ctx.strokeStyle = '#a855f7';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        for (let i = L.startIdx; i <= L.endIdx; i++) {
            const v = rsi[i];
            if (v === null) { started = false; continue; }
            const x = idxToX(i, L);
            const y = valToY(v);
            if (!started) { ctx.moveTo(x, y); started = true; }
            else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();

        const refIdx = (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length) ? hoverIdx : candles.length - 1;
        const curVal = rsi[refIdx];
        ctx.fillStyle = '#a855f7';
        ctx.font = 'bold 9.5px IBM Plex Sans, Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`RSI(14) ${curVal !== null ? curVal.toFixed(1) : '--'}`, 8, pane.top + 13);
        return curVal;
    }

    function drawMacdPane(L, candles, colors) {
        const pane = L.panes.macd;
        const { macd, signal, histogram } = App.indicators.calcMACD(candles, 12, 26, 9);
        const pad = 12;
        const plotH = pane.height - pad * 2;

        ctx.strokeStyle = colors.axisLine;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, pane.top + 0.5);
        ctx.lineTo(L.w, pane.top + 0.5);
        ctx.stroke();

        let maxAbs = 0.00001;
        for (let i = L.startIdx; i <= L.endIdx; i++) {
            if (macd[i] !== null) maxAbs = Math.max(maxAbs, Math.abs(macd[i]));
            if (signal[i] !== null) maxAbs = Math.max(maxAbs, Math.abs(signal[i]));
            if (histogram[i] !== null) maxAbs = Math.max(maxAbs, Math.abs(histogram[i]));
        }
        const midY = pane.top + pane.height / 2;
        const valToY = (v) => midY - (v / maxAbs) * (plotH / 2);

        ctx.strokeStyle = colors.grid;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(L.plotW, midY);
        ctx.stroke();

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, pane.top, L.plotW, pane.height);
        ctx.clip();

        // Histogram bars
        const barW = Math.max(1, Math.floor(L.barWidth * 0.65));
        for (let i = L.startIdx; i <= L.endIdx; i++) {
            const hVal = histogram[i];
            if (hVal === null) continue;
            const x = Math.round(idxToX(i, L));
            const y = valToY(hVal);
            ctx.fillStyle = hVal >= 0 ? 'rgba(14, 203, 129, 0.55)' : 'rgba(246, 70, 93, 0.55)';
            ctx.fillRect(x - Math.floor(barW / 2), Math.min(y, midY), barW, Math.max(1, Math.abs(y - midY)));
        }

        // MACD & Signal lines
        const drawSubLine = (arr, col) => {
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            let started = false;
            for (let i = L.startIdx; i <= L.endIdx; i++) {
                if (arr[i] === null) { started = false; continue; }
                const x = idxToX(i, L);
                const y = valToY(arr[i]);
                if (!started) { ctx.moveTo(x, y); started = true; }
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
        };
        drawSubLine(macd, '#38bdf8');
        drawSubLine(signal, '#f59e0b');
        ctx.restore();

        const refIdx = (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length) ? hoverIdx : candles.length - 1;
        const mVal = macd[refIdx];
        const sVal = signal[refIdx];
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 9.5px IBM Plex Sans, Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(
            `MACD(12,26,9) ${mVal !== null ? mVal.toFixed(2) : '--'} / ${sVal !== null ? sVal.toFixed(2) : '--'}`,
            8,
            pane.top + 13
        );
        return { macd: mVal, signal: sVal };
    }

    function drawLivePriceTag(L, market, symbol, tf, colors) {
        const y = App.utils.clamp(priceToY(market.price, L), L.panes.main.top + 10, L.panes.main.bottom - 14);
        const up = market.price >= market.prevPrice;
        const bg = up ? colors.buy : colors.sell;
        const countdown = App.utils.formatCountdown(App.simulation.getCandleCountdown(tf));

        ctx.fillStyle = bg;
        ctx.fillRect(L.plotW + 1, y - 9, RIGHT_AXIS_W - 2, 27);

        ctx.fillStyle = '#ffffff';
        ctx.font = '600 11px IBM Plex Sans, Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(App.utils.formatPrice(market.price, symbol), L.plotW + 5, y + 3);

        ctx.font = '500 10px IBM Plex Sans, Arial, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillText(countdown, L.plotW + 5, y + 14);
    }

    function drawCrosshair(L, candles, symbol, colors) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = colors.crosshair;
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.moveTo(Math.round(hoverX) + 0.5, 0);
        ctx.lineTo(Math.round(hoverX) + 0.5, L.totalAvailH);
        ctx.moveTo(0, Math.round(hoverY) + 0.5);
        ctx.lineTo(L.plotW, Math.round(hoverY) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);

        // Price tag on right axis if inside main pane
        if (hoverY <= L.panes.main.bottom) {
            const p = yToPrice(hoverY, L);
            ctx.fillStyle = colors.tagBg;
            ctx.fillRect(L.plotW + 1, hoverY - 9, RIGHT_AXIS_W - 2, 18);
            ctx.fillStyle = colors.tagText;
            ctx.font = '500 11px IBM Plex Sans, Arial, sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(App.utils.formatPrice(p, symbol), L.plotW + 5, hoverY + 3);
        }

        // Time tag on bottom axis
        const ts = (hoverIdx !== null && candles[hoverIdx])
            ? candles[hoverIdx].ts
            : xToTs(hoverX, candles, L);
        const timeStr = App.utils.formatTime(ts);
        const tw = 64;
        const bx = App.utils.clamp(hoverX - tw / 2, 2, L.plotW - tw - 2);
        ctx.fillStyle = colors.tagBg;
        ctx.fillRect(bx, L.totalAvailH + 1, tw, TIME_AXIS_H - 2);
        ctx.fillStyle = colors.tagText;
        ctx.font = '500 11px IBM Plex Sans, Arial, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(timeStr, bx + tw / 2, L.totalAvailH + 14);

        ctx.restore();
    }

    function updateLegendDOM(candles, symbol, readout, rsiVal) {
        const el = document.getElementById('chart-legend');
        if (!el || !candles.length) return;
        const idx = (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < candles.length)
            ? hoverIdx
            : candles.length - 1;
        const c = candles[idx];
        const pct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
        const colClass = c.close >= c.open ? 'text-buy' : 'text-sell';

        let html = `
            <span class="mono text-muted">O <span class="${colClass}">${App.utils.formatPrice(c.open, symbol)}</span></span>
            <span class="mono text-muted">H <span class="${colClass}">${App.utils.formatPrice(c.high, symbol)}</span></span>
            <span class="mono text-muted">L <span class="${colClass}">${App.utils.formatPrice(c.low, symbol)}</span></span>
            <span class="mono text-muted">C <span class="${colClass}">${App.utils.formatPrice(c.close, symbol)}</span></span>
            <span class="mono ${colClass}">${App.utils.formatSigned(pct)}%</span>
            <span class="mono text-muted">Vol <span class="text-secondary">${App.utils.formatCompact(c.volume)}</span></span>
        `;
        if (readout.ema9) html += `<span class="mono" style="color:#f0b90b">EMA(9): ${App.utils.formatPrice(readout.ema9, symbol)}</span>`;
        if (readout.ema21) html += `<span class="mono" style="color:#eb40b5">EMA(21): ${App.utils.formatPrice(readout.ema21, symbol)}</span>`;
        if (readout.vwap) html += `<span class="mono" style="color:#38bdf8">VWAP: ${App.utils.formatPrice(readout.vwap, symbol)}</span>`;
        if (rsiVal !== null && rsiVal !== undefined) html += `<span class="mono" style="color:#b385f8">RSI(14): ${rsiVal.toFixed(1)}</span>`;

        el.innerHTML = html;
    }

    function bindEvents() {
        const getLocal = (e) => {
            const rect = canvas.getBoundingClientRect();
            const pt = e.touches && e.touches[0] ? e.touches[0] : (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0] : e);
            return { x: pt.clientX - rect.left, y: pt.clientY - rect.top };
        };

        canvas.addEventListener('wheel', (e) => {
            e.preventDefault();
            zoomBy(e.deltaY > 0 ? 1.09 : 0.91);
        }, { passive: false });

        canvas.addEventListener('dblclick', () => resetView());

        const onDown = (e) => {
            if (!lastLayout) return;
            const { x, y } = getLocal(e);
            const tool = App.store.state.chart.activeTool;

            if (tool !== 'cursor') {
                const ts = xToTs(x, lastCandles, lastLayout);
                const price = yToPrice(y, lastLayout);
                if (tool === 'hline') {
                    App.store.getDrawings().push({ id: App.utils.uid('drw'), type: 'hline', price });
                    App.store.scheduleSave();
                    setTool('cursor');
                    return;
                }
                if (tool === 'text') {
                    pendingTextPoint = { ts, price };
                    App.events.emit('chart:openTextModal');
                    return;
                }
                isDrawing = true;
                drawStart = { ts, price, x, y };
                drawCurrent = { ts, price, x, y };
                return;
            }

            isPanning = true;
            panStartX = x;
            panStartOffset = panBars;
            canvas.style.cursor = 'grabbing';
        };

        const onMove = (e) => {
            if (!lastLayout) return;
            const { x, y } = getLocal(e);
            hoverX = x;
            hoverY = y;
            hoverIdx = xToIdx(x, lastLayout);

            if (isDrawing && drawStart) {
                drawCurrent = {
                    ts: xToTs(x, lastCandles, lastLayout),
                    price: yToPrice(y, lastLayout),
                    x,
                    y
                };
                render();
                return;
            }

            if (isPanning) {
                const dx = x - panStartX;
                panBars = panStartOffset + (dx / lastLayout.barWidth);
            }
            render();
        };

        const onUp = (e) => {
            if (isDrawing && drawStart && drawCurrent) {
                const tool = App.store.state.chart.activeTool;
                if (Math.hypot(drawCurrent.x - drawStart.x, drawCurrent.y - drawStart.y) > 4) {
                    App.store.getDrawings().push({
                        id: App.utils.uid('drw'),
                        type: tool,
                        startTs: drawStart.ts,
                        startPrice: drawStart.price,
                        endTs: drawCurrent.ts,
                        endPrice: drawCurrent.price
                    });
                    App.store.scheduleSave();
                }
                isDrawing = false;
                drawStart = null;
                drawCurrent = null;
                setTool('cursor');
            }
            if (isPanning) {
                isPanning = false;
                canvas.style.cursor = 'crosshair';
            }
        };

        canvas.addEventListener('mousedown', onDown);
        canvas.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        canvas.addEventListener('mouseleave', () => {
            hoverX = null;
            hoverY = null;
            hoverIdx = null;
            render();
        });

        // Touch support (pinch zoom + pan)
        canvas.addEventListener('touchstart', (e) => {
            if (e.touches.length === 2) {
                lastTouchDist = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
            } else {
                onDown(e);
            }
        }, { passive: false });

        canvas.addEventListener('touchmove', (e) => {
            e.preventDefault();
            if (e.touches.length === 2) {
                const dist = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
                if (lastTouchDist > 0 && Math.abs(dist - lastTouchDist) > 2) {
                    zoomBy(dist > lastTouchDist ? 0.94 : 1.06);
                    lastTouchDist = dist;
                }
            } else {
                onMove(e);
            }
        }, { passive: false });

        canvas.addEventListener('touchend', (e) => {
            lastTouchDist = 0;
            onUp(e);
        });
    }

    /**
     * Mini Equity Curve renderer for the Portfolio & Analytics tab.
     */
    function drawEquityChart(eqCanvas) {
        if (!eqCanvas) return;
        const history = App.store.state.account.equityHistory;
        const rect = eqCanvas.parentElement.getBoundingClientRect();
        if (rect.width < 30 || rect.height < 30 || !history.length) return;

        const dpr = window.devicePixelRatio || 1;
        eqCanvas.width = Math.round(rect.width * dpr);
        eqCanvas.height = Math.round(rect.height * dpr);

        const c = eqCanvas.getContext('2d');
        c.save();
        c.scale(dpr, dpr);

        const w = rect.width;
        const h = rect.height;
        const pad = 12;
        const baseEq = App.store.state.account.totalDeposited;
        const vals = history.map((pt) => pt.equity);
        const minE = Math.min(...vals, baseEq) * 0.995;
        const maxE = Math.max(...vals, baseEq) * 1.005;
        const rng = Math.max(maxE - minE, 1);

        const xOf = (i) => pad + (i / Math.max(1, history.length - 1)) * (w - pad * 2);
        const yOf = (v) => pad + (1 - (v - minE) / rng) * (h - pad * 2);

        // Baseline dashed line (total deposited)
        const baseY = yOf(baseEq);
        c.setLineDash([3, 3]);
        c.strokeStyle = 'rgba(148, 163, 184, 0.35)';
        c.beginPath();
        c.moveTo(pad, baseY);
        c.lineTo(w - pad, baseY);
        c.stroke();
        c.setLineDash([]);

        const lastEq = vals[vals.length - 1];
        const isUp = lastEq >= baseEq;
        const strokeCol = isUp ? '#0ecb81' : '#f6465d';

        c.beginPath();
        history.forEach((pt, idx) => {
            const x = xOf(idx);
            const y = yOf(pt.equity);
            if (idx === 0) c.moveTo(x, y);
            else c.lineTo(x, y);
        });
        c.strokeStyle = strokeCol;
        c.lineWidth = 1.8;
        c.stroke();

        c.lineTo(xOf(history.length - 1), h - pad);
        c.lineTo(xOf(0), h - pad);
        c.closePath();
        const grad = c.createLinearGradient(0, pad, 0, h - pad);
        grad.addColorStop(0, isUp ? 'rgba(14, 203, 129, 0.25)' : 'rgba(246, 70, 93, 0.25)');
        grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        c.fillStyle = grad;
        c.fill();

        c.restore();
    }

    App.register('chart', {
        init,
        resize,
        render,
        resetView,
        zoomBy,
        jumpToLatest,
        setTool,
        undoDrawing,
        clearDrawings,
        confirmTextDrawing,
        drawEquityChart
    });
})(window.CryptoSim);
