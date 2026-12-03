/**
 * @module indicators
 * Pure technical analysis calculations (SMA, EMA, Bollinger Bands, VWAP, RSI, MACD).
 * Stateless and deterministic — ideal for isolated debugging and verification.
 */
(function (App) {
    'use strict';

    function calcSMA(candles, period) {
        const out = new Array(candles.length).fill(null);
        if (!candles || candles.length < period || period <= 0) return out;
        let sum = 0;
        for (let i = 0; i < candles.length; i++) {
            sum += candles[i].close;
            if (i >= period) sum -= candles[i - period].close;
            if (i >= period - 1) out[i] = sum / period;
        }
        return out;
    }

    function calcEMA(candles, period) {
        const out = new Array(candles.length).fill(null);
        if (!candles || candles.length < period || period <= 0) return out;
        const k = 2 / (period + 1);
        let sum = 0;
        for (let i = 0; i < period; i++) sum += candles[i].close;
        let ema = sum / period;
        out[period - 1] = ema;
        for (let i = period; i < candles.length; i++) {
            ema = (candles[i].close - ema) * k + ema;
            out[i] = ema;
        }
        return out;
    }

    function calcBollingerBands(candles, period = 20, mult = 2) {
        const len = candles.length;
        const upper = new Array(len).fill(null);
        const middle = new Array(len).fill(null);
        const lower = new Array(len).fill(null);
        if (len < period) return { upper, middle, lower };

        for (let i = period - 1; i < len; i++) {
            let sum = 0;
            for (let j = i - period + 1; j <= i; j++) sum += candles[j].close;
            const mean = sum / period;

            let sqSum = 0;
            for (let j = i - period + 1; j <= i; j++) {
                const diff = candles[j].close - mean;
                sqSum += diff * diff;
            }
            const std = Math.sqrt(sqSum / period);
            middle[i] = mean;
            upper[i] = mean + std * mult;
            lower[i] = mean - std * mult;
        }
        return { upper, middle, lower };
    }

    function calcVWAP(candles) {
        const out = new Array(candles.length).fill(null);
        let cumPV = 0;
        let cumV = 0;
        for (let i = 0; i < candles.length; i++) {
            const c = candles[i];
            const typical = (c.high + c.low + c.close) / 3;
            const vol = Math.max(c.volume || 0, 0.0001);
            cumPV += typical * vol;
            cumV += vol;
            out[i] = cumV > 0 ? cumPV / cumV : typical;
        }
        return out;
    }

    function calcRSI(candles, period = 14) {
        const len = candles.length;
        const out = new Array(len).fill(null);
        if (len <= period) return out;

        let gains = 0;
        let losses = 0;
        for (let i = 1; i <= period; i++) {
            const diff = candles[i].close - candles[i - 1].close;
            if (diff >= 0) gains += diff;
            else losses -= diff;
        }
        let avgGain = gains / period;
        let avgLoss = losses / period;
        out[period] = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));

        for (let i = period + 1; i < len; i++) {
            const diff = candles[i].close - candles[i - 1].close;
            const gain = diff > 0 ? diff : 0;
            const loss = diff < 0 ? -diff : 0;
            avgGain = ((avgGain * (period - 1)) + gain) / period;
            avgLoss = ((avgLoss * (period - 1)) + loss) / period;
            out[i] = avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));
        }
        return out;
    }

    function calcMACD(candles, fastPeriod = 12, slowPeriod = 26, signalPeriod = 9) {
        const len = candles.length;
        const macd = new Array(len).fill(null);
        const signal = new Array(len).fill(null);
        const histogram = new Array(len).fill(null);
        if (len < slowPeriod + signalPeriod) return { macd, signal, histogram };

        const fast = calcEMA(candles, fastPeriod);
        const slow = calcEMA(candles, slowPeriod);
        for (let i = 0; i < len; i++) {
            if (fast[i] !== null && slow[i] !== null) {
                macd[i] = fast[i] - slow[i];
            }
        }

        // Compute EMA of MACD line for signal
        const k = 2 / (signalPeriod + 1);
        let firstValid = -1;
        for (let i = 0; i < len; i++) {
            if (macd[i] !== null) {
                firstValid = i;
                break;
            }
        }
        if (firstValid === -1 || firstValid + signalPeriod > len) {
            return { macd, signal, histogram };
        }

        let seedSum = 0;
        for (let i = firstValid; i < firstValid + signalPeriod; i++) seedSum += macd[i];
        let sig = seedSum / signalPeriod;
        const sigStart = firstValid + signalPeriod - 1;
        signal[sigStart] = sig;
        histogram[sigStart] = macd[sigStart] - sig;

        for (let i = sigStart + 1; i < len; i++) {
            sig = (macd[i] - sig) * k + sig;
            signal[i] = sig;
            histogram[i] = macd[i] - sig;
        }
        return { macd, signal, histogram };
    }

    App.register('indicators', {
        calcSMA,
        calcEMA,
        calcBollingerBands,
        calcVWAP,
        calcRSI,
        calcMACD
    });
})(window.CryptoSim);
