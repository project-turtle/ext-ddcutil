// Talks to monitors with the ddcutil command (DDC/CI over I2C). No UI.
//
// Every call is its own ddcutil process, run in the background: the shell
// never waits on a monitor. A monitor (an I2C bus) does one thing at a
// time, and a burst of brightness changes (a slider drag) never queues up:
// while one value is being sent, only the newest next value waits.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// VCP feature 0x10: luminance, the monitor's brightness.
const BRIGHTNESS = '10';

// A call that takes longer than this is stopped (a monitor that stopped
// answering).
const TIMEOUT_MS = 15000;

/** @returns {string|null} the ddcutil program, or null when it's missing */
export function findDdcutil() {
    return GLib.find_program_in_path('ddcutil');
}

/**
 * The monitors in `ddcutil detect --terse` that answer over DDC/CI.
 * Monitors that don't ("Invalid display", like a laptop's own screen) and
 * USB monitors are left out.
 *
 * @param {string} text
 * @returns {{bus: number, connector: string|null, mfg: string,
 *   model: string, serial: string}[]}
 */
export function parseDetect(text) {
    const displays = [];
    let current = null;
    for (const line of text.split('\n')) {
        if (/^\S/.test(line)) {
            current = /^Display\s+\d+/.test(line)
                ? {bus: null, connector: null, mfg: '', model: '', serial: ''}
                : null;
            if (current)
                displays.push(current);
            continue;
        }
        const m = current && /^\s+([^:]+):\s*(.*)$/.exec(line);
        if (!m)
            continue;
        const value = m[2].trim();
        switch (m[1].trim()) {
        case 'I2C bus': {
            const bus = /i2c-(\d+)$/.exec(value);
            if (bus)
                current.bus = Number(bus[1]);
            break;
        }
        case 'DRM connector':
            // card1-DP-1: Mutter calls it DP-1.
            current.connector = value.replace(/^card\d+-/, '') || null;
            break;
        case 'Monitor': {
            // GSM:LG ULTRAGEAR+:509RMZL4A317
            const parts = value.split(':');
            current.mfg = parts[0] ?? '';
            current.serial = parts.length > 2 ? parts.at(-1) : '';
            current.model = parts.slice(1, parts.length > 2 ? -1 : undefined).join(':');
            break;
        }
        }
    }
    return displays.filter(d => d.bus !== null);
}

/**
 * @param {string} text - `ddcutil getvcp 10 --brief`: "VCP 10 C 70 100"
 * @returns {{current: number, max: number}|null}
 */
export function parseBrightness(text) {
    const m = /^VCP\s+10\s+C\s+(\d+)\s+(\d+)/im.exec(text);
    return m ? {current: Number(m[1]), max: Number(m[2])} : null;
}

export class Ddcutil {
    /**
     * @param {object} params
     * @param {Function} params.onError - (Error) a brightness change failed
     * @param {string} [params.program] - the ddcutil to run
     */
    constructor({onError, program = 'ddcutil'}) {
        this._onError = onError;
        this._program = program;
        // bus → {chain: Promise, pending: number|null}
        this._buses = new Map();
        // Running processes → their timeout's source id.
        this._running = new Map();
        this._destroyed = false;
    }

    /** @returns {Promise<object[]>} the monitors (parseDetect()) */
    async detect() {
        return parseDetect(await this._run(['detect', '--terse']));
    }

    /**
     * @param {number} bus
     * @returns {Promise<{current: number, max: number}|null>}
     */
    getBrightness(bus) {
        return this._queue(bus, async () =>
            parseBrightness(await this._run(['getvcp', BRIGHTNESS, '--bus', String(bus), '--brief'])));
    }

    /**
     * Sends a brightness (0..max) once the monitor is free. A newer value
     * sent before then replaces this one.
     *
     * @param {number} bus
     * @param {number} value
     */
    setBrightness(bus, value) {
        const state = this._bus(bus);
        const waiting = state.pending !== null;
        state.pending = Math.round(value);
        if (waiting)
            return;
        this._queue(bus, () => {
            const v = state.pending;
            state.pending = null;
            // Without --noverify ddcutil reads the value back: twice as slow.
            return this._run(['setvcp', BRIGHTNESS, String(v), '--bus', String(bus), '--noverify']);
        }).catch(e => {
            if (!this._destroyed)
                this._onError(e);
        });
    }

    destroy() {
        this._destroyed = true;
        for (const [proc, timeoutId] of this._running) {
            GLib.source_remove(timeoutId);
            proc.force_exit();
        }
        this._running.clear();
        this._buses.clear();
    }

    _bus(bus) {
        let state = this._buses.get(bus);
        if (!state) {
            state = {chain: Promise.resolve(), pending: null};
            this._buses.set(bus, state);
        }
        return state;
    }

    // Runs fn after everything queued for the bus before it.
    _queue(bus, fn) {
        const state = this._bus(bus);
        const result = state.chain.then(fn);
        state.chain = result.catch(() => {});
        return result;
    }

    /**
     * @param {string[]} args
     * @returns {Promise<string>} what it printed, when it succeeded
     */
    _run(args) {
        return new Promise((resolve, reject) => {
            if (this._destroyed) {
                reject(new Error('Stopped'));
                return;
            }
            const command = `ddcutil ${args.join(' ')}`;
            const proc = Gio.Subprocess.new([this._program, ...args],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            const timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TIMEOUT_MS, () => {
                this._running.delete(proc);
                proc.force_exit();
                return GLib.SOURCE_REMOVE;
            });
            this._running.set(proc, timeoutId);
            proc.communicate_utf8_async(null, null, (_p, res) => {
                if (this._running.has(proc)) {
                    GLib.source_remove(this._running.get(proc));
                    this._running.delete(proc);
                }
                try {
                    const [, stdout, stderr] = proc.communicate_utf8_finish(res);
                    if (proc.get_successful()) {
                        resolve(stdout ?? '');
                        return;
                    }
                    const why = (stderr || stdout || '').trim().split('\n')[0] ||
                        (proc.get_if_signaled() ? 'stopped (no answer)' : `exit status ${proc.get_exit_status()}`);
                    reject(new Error(`${command}: ${why}`));
                } catch (e) {
                    reject(new Error(`${command}: ${e.message}`));
                }
            });
        });
    }
}
