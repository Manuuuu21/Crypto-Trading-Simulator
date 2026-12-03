/**
 * @module namespace
 * Core registry, EventBus, and per-module Debug Logger for CryptoSim Pro.
 * All modules attach to `window.CryptoSim` so debugging works cleanly in
 * browser DevTools and over both `file://` and `http://` protocols.
 */
(function (global) {
    'use strict';

    const MAX_LOG_ENTRIES = 250;
    const listeners = new Map();
    const debugLogs = [];
    const registeredModules = [];
    let verboseConsole = false;

    const events = {
        on(event, handler) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event).add(handler);
            return () => this.off(event, handler);
        },

        off(event, handler) {
            const set = listeners.get(event);
            if (set) set.delete(handler);
        },

        emit(event, payload) {
            const set = listeners.get(event);
            if (!set) return;
            set.forEach((fn) => {
                try {
                    fn(payload);
                } catch (err) {
                    debug.error('eventbus', `Handler error on "${event}"`, err);
                }
            });
        }
    };

    const debug = {
        perf: {
            lastTickMs: 0,
            lastChartMs: 0,
            tickCount: 0
        },

        setVerbose(flag) {
            verboseConsole = Boolean(flag);
            this.info('debug', `Console verbose logging ${verboseConsole ? 'ENABLED' : 'DISABLED'}`);
        },

        isVerbose() {
            return verboseConsole;
        },

        record(level, moduleName, message, data = null) {
            const entry = {
                id: debugLogs.length + 1,
                ts: new Date().toLocaleTimeString('en-US', { hour12: false }),
                level,
                module: moduleName,
                message,
                data
            };
            debugLogs.push(entry);
            if (debugLogs.length > MAX_LOG_ENTRIES) debugLogs.shift();

            if (verboseConsole || level === 'error' || level === 'warn') {
                const tag = `[CryptoSim:${moduleName}]`;
                if (level === 'error') console.error(tag, message, data || '');
                else if (level === 'warn') console.warn(tag, message, data || '');
                else console.log(tag, message, data || '');
            }

            events.emit('debug:log', entry);
            return entry;
        },

        info(mod, msg, data) { return this.record('info', mod, msg, data); },
        warn(mod, msg, data) { return this.record('warn', mod, msg, data); },
        error(mod, msg, data) { return this.record('error', mod, msg, data); },

        getLogs(moduleFilter = 'all') {
            if (!moduleFilter || moduleFilter === 'all') return debugLogs.slice().reverse();
            return debugLogs.filter((l) => l.module === moduleFilter).reverse();
        },

        clearLogs() {
            debugLogs.length = 0;
            events.emit('debug:cleared');
        },

        getModules() {
            return registeredModules.slice();
        },

        dumpState() {
            const state = global.CryptoSim.store ? global.CryptoSim.store.state : null;
            console.log('[CryptoSim State Snapshot]', state);
            return state;
        }
    };

    const CryptoSim = {
        version: '2.0.0-modular',
        events,
        debug,
        register(name, api) {
            this[name] = api;
            if (!registeredModules.includes(name)) {
                registeredModules.push(name);
            }
            debug.info('core', `Module registered: ${name}`);
            return api;
        }
    };

    global.CryptoSim = CryptoSim;
})(window);
