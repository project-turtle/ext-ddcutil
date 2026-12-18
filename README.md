# Monitor Brightness

A brightness slider for external monitors in
[Turtle Shell](https://github.com/project-turtle/turtle-shell) quick settings, like the
stock Brightness slider is for a laptop's own screen. It changes the monitor's real
backlight over DDC/CI, the same way the buttons on the monitor do, using
[ddcutil](https://www.ddcutil.com/).

The slider sets every monitor to the same brightness. The line above it names the
monitor, as Settings → Displays does. With two or more monitors it says **All
Monitors**: click it for a slider per monitor. You can also scroll over the control in
the top bar.

It needs a Turtle Shell with slider labels and menu sliders for extensions
(`sliderLabel` and `menu.addSlider()`).

To install it, open Settings → Extensions, click **+**, choose **GitHub Repository…**
and enter `project-turtle/ext-ddcutil`. You can also run
`turtle-ext install github:project-turtle/ext-ddcutil`.

## Setup

1. Install ddcutil. On Fedora: `sudo dnf install ddcutil`. Its package lets the
   person at the computer reach the monitors and loads the `i2c-dev` kernel module.
2. Restart the computer, so both take effect.
3. Make sure DDC/CI is on in the monitor's own on-screen menu. Most monitors have it on
   already.

The slider shows up once a monitor answers. Without ddcutil, or when no monitor
answers, it stays hidden and a notification says why.

## Troubleshooting

- Run `ddcutil detect` in a terminal. Each monitor it lists under **Display** works
  with this extension. A monitor under **Invalid display** doesn't answer over DDC/CI:
  a laptop's own screen never does, and some docks, adapters and KVM switches don't
  pass DDC/CI through.
- Right-click the control and choose **Detect Monitors Again** after changing cables
  or settings. It also looks again by itself whenever a monitor is plugged in or
  wakes up.
- Brightness changed with the monitor's own buttons shows up after **Detect Monitors
  Again**. The extension doesn't poll the monitors.
- Read the extension's log in Settings → Extensions → View Logs, or with
  `turtle-ext logs org.turtleos.monitor-brightness`.

## How it works

Every change runs `ddcutil setvcp 10 <value> --bus <n> --noverify` in the background,
so the shell never waits on a monitor. A monitor takes a tenth of a second or more
per change. While one change is on its way, only the newest next value waits, so
dragging the slider never builds up a queue. Each monitor has its own queue, so
several monitors change side by side.

`ddcutil.js` runs ddcutil and reads its output. `extension.js` is the control and its
menu.

## Tests

`gjs -m tests/ddcutil-test.js` checks the parsing and the queueing against
`tests/fake-ddcutil`, a stand-in that touches no monitor.

## Credits

Inspired by [Brightness control using ddcutil](https://github.com/daitj/gnome-display-brightness-ddcutil)
for GNOME Shell.

Monitor Brightness is licensed under GPL-2.0-or-later. See `LICENSE`.
