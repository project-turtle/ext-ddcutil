// Monitor Brightness: a brightness slider for external monitors, like the
// stock Brightness slider is for a laptop's own screen. It talks to the
// monitors over DDC/CI with ddcutil (ddcutil.js).
//
// The slider sets every monitor to the same brightness. The line above it
// names the monitor, named as Settings → Displays names it. With two or
// more monitors it says "All Monitors" and opens a menu with a slider for
// each. The control only shows while there's a monitor to control.

import St from 'gi://St';

import {Ddcutil, findDdcutil} from './ddcutil.js';

// One scroll wheel step over the top bar icon (of 0..1).
const SCROLL_STEP = 0.05;
// A monitor that was just plugged in or woke up answers over DDC/CI a
// moment after the shell sees it.
const SETTLE_MS = 1500;
// When fewer monitors answer than are plugged in, look again after these.
const RETRY_MS = [3000, 6000];

const Problem = {
    MISSING: 'ddcutil-missing',
    NO_ANSWER: 'no-answer',
};

export default class MonitorBrightnessExtension {
    enable(ctx) {
        this._ctx = ctx;
        // {key, bus, name, max, raw (last value sent or read), value (0..1)}
        this._monitors = [];
        // key → the menu's slider for that monitor
        this._menuSliders = new Map();
        this._detectId = 0;
        this._detectGeneration = 0;
        ctx.loadStylesheet('stylesheet.css');

        this._ddc = new Ddcutil({
            onError: e => this._ctx?.warn(e.message),
        });

        this._control = ctx.registerControl({
            id: 'brightness',
            name: 'Monitor Brightness',
            icon: 'icons/display-brightness-symbolic.svg',
            hasSlider: true,
            hasMenu: true,
            hasShortText: true,
            visible: false,
            placement: 'qs',
            onSliderChanged: value => this._setAll(value),
            onScroll: (_dx, dy) => this._scroll(dy),
            buildMenu: menu => this._buildMenu(menu),
            getContextSettings: () => this._contextSettings(),
        });

        this._monitorManager = global.backend.get_monitor_manager();
        this._monitorsChangedId = this._monitorManager.connect('monitors-changed',
            ctx.guard(() => this._scheduleDetect(SETTLE_MS), 'monitors changed'));
        this._detect();
    }

    disable() {
        this._monitorManager.disconnect(this._monitorsChangedId);
        this._ddc.destroy();
        this._menuSliders.clear();
        this._monitors = [];
        this._monitorManager = null;
        this._ddc = null;
        this._control = null;
        this._ctx = null;
    }

    // --- Finding the monitors ---

    _scheduleDetect(ms, attempt = 0) {
        if (this._detectId)
            this._ctx.removeTimeout(this._detectId);
        // A detection still running is out of date.
        this._detectGeneration++;
        this._detectId = this._ctx.addTimeout(ms, () => {
            this._detectId = 0;
            this._detect(attempt);
        });
    }

    async _detect(attempt = 0) {
        const generation = ++this._detectGeneration;
        const current = () => this._ctx && generation === this._detectGeneration;

        if (!findDdcutil()) {
            this._setMonitors([]);
            this._report(Problem.MISSING);
            return;
        }

        let found = [];
        try {
            found = await this._ddc.detect();
        } catch (e) {
            if (current())
                this._ctx.warn(e.message);
        }
        if (!current())
            return;

        const monitors = await Promise.all(found.map(async display => {
            try {
                const brightness = await this._ddc.getBrightness(display.bus);
                if (!brightness || brightness.max <= 0)
                    throw new Error('it has no brightness setting');
                return this._describe(display, brightness);
            } catch (e) {
                if (current())
                    this._ctx.warn(`${display.model || `Bus ${display.bus}`}: ${e.message}`);
                return null;
            }
        }));
        if (!current())
            return;

        this._setMonitors(monitors.filter(Boolean));
        const plugged = this._externalMonitors().length;
        if (this._monitors.length < plugged && attempt < RETRY_MS.length) {
            this._scheduleDetect(RETRY_MS[attempt], attempt + 1);
            return;
        }
        this._report(this._monitors.length === 0 && plugged > 0 ? Problem.NO_ANSWER : null);
        this._ctx.log(`Monitors: ${this._monitors.map(m =>
            `${m.name} (bus ${m.bus}, ${m.raw}/${m.max})`).join(', ') || 'none'}`);
    }

    // The monitors Mutter shows, other than a laptop's own screen.
    _externalMonitors() {
        return this._monitorManager.get_monitors()
            .filter(m => m.is_active() && !m.is_builtin());
    }

    _describe(display, {current, max}) {
        // Named like Settings → Displays does ("LG Electronics 27\"").
        const monitor = this._monitorManager.get_monitors().find(m =>
            (display.connector && m.get_connector() === display.connector) ||
            (display.serial && m.get_serial() === display.serial));
        return {
            key: display.connector ?? `bus-${display.bus}`,
            bus: display.bus,
            name: monitor?.get_display_name() || display.model || `Monitor ${display.bus}`,
            max,
            raw: current,
            value: Math.min(1, current / max),
        };
    }

    _setMonitors(monitors) {
        const before = this._monitors.map(m => `${m.key}:${m.name}`).join();
        this._monitors = monitors;
        this._control.visible = monitors.length > 0;
        this._control.hasMenu = monitors.length > 1;
        this._control.sliderLabel = monitors.length > 1
            ? 'All Monitors' : monitors[0]?.name ?? null;
        this._sync();
        if (monitors.map(m => `${m.key}:${m.name}`).join() !== before)
            this._control.rebuildMenu();
    }

    // Tells about a problem once (until it's fixed and comes back).
    _report(problem) {
        const store = this._ctx.store;
        if (store.get('problem', null) === problem)
            return;
        store.set('problem', problem);
        if (problem === Problem.MISSING) {
            this._ctx.notify('Monitor Brightness needs ddcutil',
                'Install the ddcutil package, then restart the computer so it can reach your monitors.');
        } else if (problem === Problem.NO_ANSWER) {
            this._ctx.notify('No monitor answered to brightness changes',
                'Turn on DDC/CI in your monitor\'s own menu. Monitor Brightness looks again when a monitor is plugged in.');
        }
    }

    // --- Changing brightness ---

    _average() {
        if (this._monitors.length === 0)
            return 0;
        return this._monitors.reduce((sum, m) => sum + m.value, 0) / this._monitors.length;
    }

    _send(monitor) {
        const raw = Math.round(monitor.value * monitor.max);
        if (raw === monitor.raw)
            return;
        monitor.raw = raw;
        this._ddc.setBrightness(monitor.bus, raw);
    }

    // The main slider (or scrolling): every monitor alike.
    _setAll(value) {
        for (const monitor of this._monitors) {
            monitor.value = value;
            this._send(monitor);
        }
        this._sync({slider: false});
    }

    _setOne(key, value) {
        const monitor = this._monitors.find(m => m.key === key);
        if (!monitor)
            return;
        monitor.value = value;
        this._send(monitor);
        this._sync({menuSliders: false});
    }

    _scroll(dy) {
        if (!dy || this._monitors.length === 0)
            return false;
        const value = Math.clamp(this._average() - dy * SCROLL_STEP, 0, 1);
        this._setAll(value);
        this._control.sliderValue = value;
        return true;
    }

    // Shows the values. The slider being dragged is left alone.
    _sync({slider = true, menuSliders = true} = {}) {
        const control = this._control;
        const average = this._average();
        const percent = `${Math.round(average * 100)}%`;
        if (slider)
            control.sliderValue = average;
        control.shortText = percent;
        control.subtitle = this._monitors.length ? percent : null;
        if (menuSliders) {
            // (setValue() doesn't call the slider's onChange.)
            for (const monitor of this._monitors)
                this._menuSliders.get(monitor.key)?.setValue(monitor.value);
        }
    }

    // --- Menu ---

    // A slider per monitor, its name above it (like the stock Brightness
    // menu's).
    _buildMenu(menu) {
        this._menuSliders.clear();
        if (this._monitors.length < 2)
            return;
        for (const {key, name, value} of this._monitors) {
            const label = new St.Label({
                text: name,
                style_class: 'turtle-monitor-brightness-name',
            });
            menu.addWidget(label);
            const slider = menu.addSlider(value, v => this._setOne(key, v),
                {accessibleName: name});
            this._menuSliders.set(key, slider);
            label.connect('destroy', () => {
                if (this._menuSliders.get(key) === slider)
                    this._menuSliders.delete(key);
            });
        }
    }

    _contextSettings() {
        return [{
            type: 'button',
            label: 'Detect Monitors Again',
            onClick: () => this._scheduleDetect(0),
        }];
    }
}
