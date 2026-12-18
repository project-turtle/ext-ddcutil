// Tests ddcutil.js against tests/fake-ddcutil (no monitor is touched).
//   gjs -m tests/ddcutil-test.js

import GLib from 'gi://GLib';
import System from 'system';

import {Ddcutil, parseBrightness, parseDetect} from '../ddcutil.js';

const here = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
let failures = 0;

function check(ok, what) {
    print(`${ok ? 'ok' : 'FAIL'}: ${what}`);
    if (!ok)
        failures++;
}

// ddcutil 3.0.2's output: a DDC/CI monitor, a laptop screen, a USB one.
const DETECT = `Display 1
   I2C bus:          /dev/i2c-6
   DRM connector:    card1-DP-1
   drm_connector_id: 457
   Monitor:          GSM:LG ULTRAGEAR+:509RMZL4A317

Invalid display
   I2C bus:          /dev/i2c-5
   DRM connector:    card1-eDP-1
   Monitor:          BOE:NE160QDM-NZ6:

Display 2
   I2C bus:          /dev/i2c-9
   DRM connector:    card1-HDMI-A-1
   Monitor:          DEL:DELL U2720Q:ABC123

Display 3
   USB bus:device:   3.4
   Monitor:          APP:Studio Display:XYZ
`;

const displays = parseDetect(DETECT);
check(displays.length === 2, `two DDC/CI monitors (${displays.length})`);
check(displays[0]?.bus === 6 && displays[0]?.connector === 'DP-1', 'bus and connector');
check(displays[0]?.mfg === 'GSM' && displays[0]?.model === 'LG ULTRAGEAR+' &&
    displays[0]?.serial === '509RMZL4A317', 'monitor id');
check(displays[1]?.bus === 9 && displays[1]?.connector === 'HDMI-A-1', 'second monitor');
check(parseDetect('No displays found.\n').length === 0, 'no monitors');

check(JSON.stringify(parseBrightness('VCP 10 C 70 100\n')) === '{"current":70,"max":100}', 'brightness');
check(parseBrightness('VCP 10 ERR\n') === null, 'brightness error');

// --- Against the fake ---

const dir = GLib.dir_make_tmp('fake-ddcutil-XXXXXX');
GLib.setenv('FAKE_DDCUTIL_DIR', dir, true);
GLib.file_set_contents(`${dir}/detect`, DETECT);
GLib.file_set_contents(`${dir}/bus-6`, '40\n');
GLib.file_set_contents(`${dir}/bus-9`, '80\n');
GLib.file_set_contents(`${dir}/log`, '');
const read = name => new TextDecoder().decode(GLib.file_get_contents(`${dir}/${name}`)[1]).trim();
const sleep = ms => new Promise(r => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    r();
    return GLib.SOURCE_REMOVE;
}));

const errors = [];
const ddc = new Ddcutil({program: `${here}/fake-ddcutil`, onError: e => errors.push(e.message)});

async function main() {
    const found = await ddc.detect();
    check(found.map(d => d.bus).join() === '6,9', 'detect through the fake');
    const b = await ddc.getBrightness(6);
    check(b?.current === 40 && b?.max === 100, 'read 40');

    // 20 values at once: only the last goes out. The other monitor is
    // written at the same time.
    GLib.file_set_contents(`${dir}/log`, '');
    const start = Date.now();
    for (let v = 1; v <= 20; v++)
        ddc.setBrightness(6, v);
    ddc.setBrightness(9, 55);
    // A read waits for the writes before it.
    const after = await ddc.getBrightness(6);
    const took = Date.now() - start;
    const sets = read('log').split('\n').filter(l => l.startsWith('setvcp'));
    check(sets.filter(l => l.includes('--bus 6')).map(l => l.split(' ')[2]).join() === '20',
        `bus 6 got only 20 (${sets.join(' | ')})`);
    check(after?.current === 20, `read after writes: 20 (${after?.current})`);
    check(read('bus-9') === '55', 'bus 9 got 55');
    check(took < 1000, `the two monitors went side by side (${took} ms)`);
    check(sets.every(l => l.includes('--noverify')), 'no read-back');

    // A drag: a value every 20 ms for 1 s, while each write takes 200 ms.
    // The first goes out at once, the last one last, and few in between.
    GLib.file_set_contents(`${dir}/log`, '');
    for (let v = 30; v <= 80; v++) {
        ddc.setBrightness(6, v);
        await sleep(20);
    }
    await ddc.getBrightness(6);
    const drag = read('log').split('\n').filter(l => l.startsWith('setvcp'))
        .map(l => Number(l.split(' ')[2]));
    check(drag[0] === 30 && drag.at(-1) === 80 && drag.length <= 8,
        `drag: ${drag.length} writes (${drag.join()})`);
    check(read('bus-6') === '80', 'the monitor ends at 80');

    // A monitor that's gone: the error is reported.
    ddc.setBrightness(3, 10);
    await sleep(300);
    check(errors.length === 1 && /Display not found/.test(errors[0]), `error reported (${errors})`);

    // After destroy() nothing runs.
    ddc.destroy();
    let rejected = false;
    await ddc.detect().catch(() => {
        rejected = true;
    });
    check(rejected, 'stopped after destroy()');
}

const loop = new GLib.MainLoop(null, false);
main().catch(e => {
    print(`FAIL: ${e.message}\n${e.stack}`);
    failures++;
}).finally(() => loop.quit());
loop.run();
GLib.spawn_command_line_sync(`rm -rf ${dir}`);
print(failures ? `${failures} failed` : 'all passed');
System.exit(failures ? 1 : 0);
