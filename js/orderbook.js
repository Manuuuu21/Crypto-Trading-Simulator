/**
 * @module orderbook
 * Simulated Limit Order Book (LOB), Liquidity Slippage Calculator,
 * Market Depth Chart Canvas renderer, and Live Trades Tape renderer.
 */
(function (App) {
    'use strict';

    const LEVELS = 14;
    const bookBySymbol = {};

    function getTickSize(symbol) {
        const saved = App.store.state.ui.tickSizeBySymbol[symbol];
        if (saved) return saved;
        const cfg = App.config.MARKETS[symbol];
        return cfg ? cfg.defaultTickSize : 1;
    }

    function setTickSize(symbol, tickSize) {
        App.store.state.ui.tickSizeBySymbol[symbol] = Number(tickSize);
        App.store.scheduleSave();
        update(symbol);
        App.events.emit('orderbook:updated', { symbol });
    }

    function update(symbol) {
        const market = App.store.state.markets[symbol];
        const cfg = App.config.MARKETS[symbol];
        if (!market || !cfg) return null;

        const tick = getTickSize(symbol);
        const price = market.price;
        const imbalance = market.orderFlowImbalance || 0; // -1 to +1

        // Spread widens organically during high volatility
        const volRatio = market.localVol / cfg.baseVolatility;
        const halfSpread = Math.max(tick * 0.5, price * 0.00008 * volRatio);

        const bestBid = Math.floor((price - halfSpread) / tick) * tick;
        const bestAsk = Math.ceil((price + halfSpread) / tick) * tick;

        const bids = [];
        const asks = [];
        let cumBid = 0;
        let cumAsk = 0;

        // Base qty per level scaled from liquidityDepth
        const baseLvlQty = (cfg.liquidityDepth / price) * 0.0045;

        for (let i = 0; i < LEVELS; i++) {
            const distFactor = 1 + i * 0.14;
            const bidSkew = Math.max(0.35, 1 + imbalance * 0.55);
            const askSkew = Math.max(0.35, 1 - imbalance * 0.55);

            // Occasional whale wall resting in the book
            const bidWall = (i === 4 || i === 9) && Math.random() < 0.25 ? 2.8 : 1.0;
            const askWall = (i === 3 || i === 8) && Math.random() < 0.25 ? 2.8 : 1.0;

            const bidSize = baseLvlQty * distFactor * bidSkew * bidWall * (0.45 + Math.random() * 1.15);
            const askSize = baseLvlQty * distFactor * askSkew * askWall * (0.45 + Math.random() * 1.15);

            const bidPrice = Math.max(tick, bestBid - i * tick);
            const askPrice = bestAsk + i * tick;

            cumBid += bidSize;
            cumAsk += askSize;

            bids.push({ price: bidPrice, size: bidSize, cum: cumBid, notional: bidPrice * bidSize });
            asks.push({ price: askPrice, size: askSize, cum: cumAsk, notional: askPrice * askSize });
        }

        const totalDepth = cumBid + cumAsk || 1;
        const bidRatioPct = (cumBid / totalDepth) * 100;
        const spread = Math.max(0, bestAsk - bestBid);
        const spreadBps = price > 0 ? (spread / price) * 10000 : 0;

        const snapshot = {
            symbol,
            tick,
            midPrice: price,
            bestBid,
            bestAsk,
            spread,
            spreadBps,
            bids,
            asks,
            maxCum: Math.max(cumBid, cumAsk, 0.0001),
            bidRatioPct
        };

        bookBySymbol[symbol] = snapshot;
        return snapshot;
    }

    function getBook(symbol) {
        return bookBySymbol[symbol] || update(symbol);
    }

    /**
     * Walks the order book levels to estimate realistic market-order VWAP & slippage.
     */
    function estimateExecution(symbol, side, qty) {
        const book = getBook(symbol);
        const market = App.store.state.markets[symbol];
        if (!book || !market || qty <= 0) {
            const p = market ? market.price : 0;
            return { fillPrice: p, slippagePct: 0 };
        }
        const levels = side === 'buy' ? book.asks : book.bids;
        let remaining = qty;
        let cost = 0;

        for (let i = 0; i < levels.length && remaining > 0; i++) {
            const take = Math.min(remaining, levels[i].size);
            cost += take * levels[i].price;
            remaining -= take;
        }
        // Any excess beyond top 14 levels walks slightly deeper
        if (remaining > 0) {
            const tailLevel = levels[levels.length - 1];
            const extraSlip = side === 'buy' ? 1.0012 : 0.9988;
            cost += remaining * tailLevel.price * extraSlip;
        }

        const fillPrice = cost / qty;
        const slippagePct = Math.abs((fillPrice - market.price) / market.price) * 100;
        return { fillPrice, slippagePct };
    }

    function drawDepthChart(canvas, symbol) {
        if (!canvas) return;
        const book = getBook(symbol);
        if (!book) return;

        const rect = canvas.parentElement.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) return;

        const dpr = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) {
            canvas.width = Math.round(rect.width * dpr);
            canvas.height = Math.round(rect.height * dpr);
        }

        const ctx = canvas.getContext('2d');
        ctx.save();
        ctx.scale(dpr, dpr);

        const w = rect.width;
        const h = rect.height;
        const padBottom = 22;
        const padTop = 18;
        const plotH = h - padBottom - padTop;
        const midX = w / 2;

        const isLight = document.body.classList.contains('light-mode');
        ctx.clearRect(0, 0, w, h);

        // Subtle grid
        ctx.strokeStyle = isLight ? 'rgba(30,35,41,0.06)' : 'rgba(132,142,156,0.08)';
        ctx.lineWidth = 1;
        for (let i = 1; i <= 3; i++) {
            const gy = padTop + (plotH / 4) * i;
            ctx.beginPath();
            ctx.moveTo(0, gy);
            ctx.lineTo(w, gy);
            ctx.stroke();
        }

        const maxCum = book.maxCum * 1.08;
        const count = book.bids.length;
        const buyCol = isLight ? '#03a66d' : '#0ecb81';
        const sellCol = isLight ? '#cf304a' : '#f6465d';

        // Bids curve (left half, from midX leftward)
        ctx.beginPath();
        ctx.moveTo(midX - 2, padTop + plotH);
        for (let i = 0; i < count; i++) {
            const x = midX - 2 - ((i / (count - 1)) * (midX - 8));
            const y = padTop + plotH - (book.bids[i].cum / maxCum) * plotH;
            ctx.lineTo(x, y);
        }
        ctx.lineTo(6, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = isLight ? 'rgba(3, 166, 109, 0.16)' : 'rgba(14, 203, 129, 0.18)';
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < count; i++) {
            const x = midX - 2 - ((i / (count - 1)) * (midX - 8));
            const y = padTop + plotH - (book.bids[i].cum / maxCum) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = buyCol;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Asks curve (right half, from midX rightward)
        ctx.beginPath();
        ctx.moveTo(midX + 2, padTop + plotH);
        for (let i = 0; i < count; i++) {
            const x = midX + 2 + ((i / (count - 1)) * (midX - 8));
            const y = padTop + plotH - (book.asks[i].cum / maxCum) * plotH;
            ctx.lineTo(x, y);
        }
        ctx.lineTo(w - 6, padTop + plotH);
        ctx.closePath();
        ctx.fillStyle = isLight ? 'rgba(207, 48, 74, 0.16)' : 'rgba(246, 70, 93, 0.18)';
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < count; i++) {
            const x = midX + 2 + ((i / (count - 1)) * (midX - 8));
            const y = padTop + plotH - (book.asks[i].cum / maxCum) * plotH;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = sellCol;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Center divider + labels
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = isLight ? 'rgba(30,35,41,0.18)' : 'rgba(132,142,156,0.28)';
        ctx.beginPath();
        ctx.moveTo(midX, padTop);
        ctx.lineTo(midX, padTop + plotH);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = isLight ? '#707a8a' : '#848e9c';
        ctx.font = '11px IBM Plex Sans, Arial, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(App.utils.formatPrice(book.bids[count - 1].price, symbol), 6, h - 6);
        ctx.textAlign = 'center';
        ctx.fillText(App.utils.formatPrice(book.midPrice, symbol), midX, h - 6);
        ctx.textAlign = 'right';
        ctx.fillText(App.utils.formatPrice(book.asks[count - 1].price, symbol), w - 6, h - 6);

        ctx.restore();
    }

    App.register('orderbook', {
        getTickSize,
        setTickSize,
        update,
        getBook,
        estimateExecution,
        drawDepthChart
    });
})(window.CryptoSim);
