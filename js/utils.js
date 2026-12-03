/**
 * @module utils
 * Formatting helpers, math utilities, Gaussian PRNG, CSV exporter, and Web Audio feedback.
 */
(function (App) {
    'use strict';

    let audioCtx = null;

    function clamp(val, min, max) {
        return Math.max(min, Math.min(max, val));
    }

    /**
     * Box-Muller standard normal N(0, 1) sample.
     */
    function randn() {
        let u = 0;
        let v = 0;
        while (u === 0) u = Math.random();
        while (v === 0) v = Math.random();
        return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    }

    function uid(prefix = 'id') {
        return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    }

    function formatNum(num, decimals = 2) {
        if (!Number.isFinite(num)) return (0).toFixed(decimals);
        return num.toLocaleString('en-US', {
            minimumFractionDigits: decimals,
            maximumFractionDigits: decimals
        });
    }

    function formatPrice(price, symbolOrDecimals) {
        let dec = 2;
        if (typeof symbolOrDecimals === 'number') {
            dec = symbolOrDecimals;
        } else if (typeof symbolOrDecimals === 'string' && App.config.MARKETS[symbolOrDecimals]) {
            dec = App.config.MARKETS[symbolOrDecimals].priceDecimals;
        }
        return formatNum(price, dec);
    }

    function formatQty(qty, symbol) {
        const market = App.config.MARKETS[symbol];
        const dec = market ? market.qtyDecimals : 4;
        return Number(qty || 0).toFixed(dec);
    }

    function formatCompact(num) {
        const abs = Math.abs(num);
        if (abs >= 1e9) return (num / 1e9).toFixed(2) + 'B';
        if (abs >= 1e6) return (num / 1e6).toFixed(2) + 'M';
        if (abs >= 1e3) return (num / 1e3).toFixed(2) + 'K';
        return num.toFixed(2);
    }

    function formatSigned(num, decimals = 2, suffix = '') {
        const prefix = num > 0.0000001 ? '+' : '';
        return `${prefix}${formatNum(num, decimals)}${suffix}`;
    }

    function formatSecondary(usdAmount, storeState) {
        const code = storeState.ui.secondaryCurrency;
        if (!code || code === 'NONE') return '';
        const meta = App.config.SECONDARY_CURRENCIES[code];
        const rate = storeState.fxRates[code] || (meta ? meta.defaultRate : 1);
        const val = usdAmount * rate;
        const sign = val < -0.005 ? '-' : '';
        return `${sign}${meta.symbol}${formatNum(Math.abs(val), 2)}`;
    }

    function formatTime(tsMs) {
        const d = new Date(tsMs);
        return d.toLocaleTimeString('en-US', { hour12: false });
    }

    function formatCountdown(seconds) {
        const s = Math.max(0, Math.floor(seconds));
        const mins = Math.floor(s / 60);
        const secs = s % 60;
        return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    }

    function parseNumericInput(str) {
        if (typeof str === 'number') return Number.isFinite(str) ? str : NaN;
        if (!str) return NaN;
        return parseFloat(String(str).replace(/,/g, '').trim());
    }

    function playSound(type) {
        try {
            if (!App.store || !App.store.state.ui.soundEnabled) return;
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            if (!audioCtx) audioCtx = new Ctx();
            if (audioCtx.state === 'suspended') audioCtx.resume();

            const now = audioCtx.currentTime;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.connect(gain);
            gain.connect(audioCtx.destination);

            if (type === 'fill') {
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(660, now);
                osc.frequency.exponentialRampToValueAtTime(990, now + 0.09);
                gain.gain.setValueAtTime(0.06, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
                osc.start(now);
                osc.stop(now + 0.15);
            } else if (type === 'close_profit') {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(523.25, now);
                osc.frequency.setValueAtTime(659.25, now + 0.06);
                osc.frequency.setValueAtTime(783.99, now + 0.12);
                gain.gain.setValueAtTime(0.07, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
                osc.start(now);
                osc.stop(now + 0.25);
            } else if (type === 'alert' || type === 'liquidated') {
                osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(220, now);
                osc.frequency.exponentialRampToValueAtTime(110, now + 0.22);
                gain.gain.setValueAtTime(0.07, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
                osc.start(now);
                osc.stop(now + 0.28);
            } else {
                osc.type = 'sine';
                osc.frequency.setValueAtTime(440, now);
                gain.gain.setValueAtTime(0.03, now);
                gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
                osc.start(now);
                osc.stop(now + 0.08);
            }
        } catch (_) {
            // Silently ignore browser autoplay restrictions
        }
    }

    function exportTradesCSV(trades) {
        if (!trades || trades.length === 0) return false;
        const headers = ['Time', 'Symbol', 'Mode', 'Side', 'Type', 'Qty', 'Price', 'Fee_USDT', 'Realized_PnL', 'ROI_Pct'];
        const rows = trades.map((t) => [
            new Date(t.ts).toISOString(),
            t.symbol,
            t.mode,
            t.side,
            t.orderType || 'market',
            t.qty,
            t.price,
            (t.fee || 0).toFixed(4),
            t.pnl !== null && t.pnl !== undefined ? t.pnl.toFixed(4) : '',
            t.roiPct !== null && t.roiPct !== undefined ? t.roiPct.toFixed(2) : ''
        ]);
        const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `cryptosim_trades_${Date.now()}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return true;
    }

    App.register('utils', {
        clamp,
        randn,
        uid,
        formatNum,
        formatPrice,
        formatQty,
        formatCompact,
        formatSigned,
        formatSecondary,
        formatTime,
        formatCountdown,
        parseNumericInput,
        playSound,
        exportTradesCSV
    });
})(window.CryptoSim);
