# DDC Util Monitor Brightness

A brightness slider for external monitors in
[Turtle Shell](https://github.com/project-turtle/turtle-shell) quick settings. It changes
the monitor's real backlight over DDC/CI, just like the buttons on the monitor, using
[ddcutil](https://www.ddcutil.com/).

- One monitor: the slider is labelled with its name.
- Two or more: the slider sets them all, and **All Monitors** opens a slider for each.
- Scroll over the control in the top bar to change brightness too.

## Install

1. [Set up ddcutil](#set-up-ddcutil-on-fedora) and [check that it works](#check-that-it-works).
2. Open Settings → Extensions, click **+**, choose **GitHub Repository…** and enter
   `project-turtle/ext-ddcutil`. Or run:

   ```sh
   turtle-ext install github:project-turtle/ext-ddcutil
   ```

The slider appears once a monitor answers. If ddcutil is missing or no monitor answers,
the slider stays hidden and a notification tells you why.

## Set up ddcutil on Fedora

1. **Install ddcutil.**

   ```sh
   sudo dnf install ddcutil
   ```

   The Fedora package loads the `i2c-dev` kernel module at boot and gives the person
   logged in access to the monitors.

2. **Turn on DDC/CI on the monitor.** Find it in the monitor's own on-screen menu. Most
   monitors have it on already, but some turn it off after a reset or firmware update.

3. **Give the `i2c` group access (recommended).** The default access set up by Fedora
   can briefly fail after suspend, and it doesn't work for every setup. Giving a group
   access is more reliable:

   ```sh
   sudo groupadd -f --system i2c
   sudo usermod -aG i2c $USER
   echo 'SUBSYSTEM=="i2c-dev", KERNEL=="i2c-[0-9]*", GROUP="i2c", MODE="0660"' \
     | sudo tee /etc/udev/rules.d/60-ddcutil-i2c-group.rules
   ```

   More details: [ddcutil: I2C permissions](https://www.ddcutil.com/i2c_permissions/).

4. **Restart the computer** so the module, the rule and your group membership all take
   effect.

## Check that it works

Run these in a normal terminal, **without `sudo`**. If one step fails, see
[Troubleshooting](#troubleshooting).

1. The I2C devices exist and belong to the `i2c` group, and your user is in that group:

   ```sh
   ls -l /dev/i2c-*      # expect: crw-rw----. 1 root i2c ...
   id -nG | grep -w i2c  # expect: i2c appears in the output
   ```

2. ddcutil finds your monitor:

   ```sh
   ddcutil detect
   ```

   Each monitor should show up under **Display 1**, **Display 2**, and so on, with an
   `I2C bus` line. A monitor shown under **Invalid display** can't be controlled.

3. ddcutil can read the brightness:

   ```sh
   ddcutil getvcp 10
   # VCP code 0x10 (Brightness): current value = 70, max value = 100
   ```

4. ddcutil can change the brightness. The monitor should get visibly dimmer, then
   brighter:

   ```sh
   ddcutil setvcp 10 30
   ddcutil setvcp 10 80
   ```

   With more than one monitor, add `--display 2` (or another number) to test each one.

When all four steps work, the extension works too. If you installed it before setting
up ddcutil, right-click its control in the top bar and choose **Detect Monitors Again**.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `ddcutil: command not found` | Install it: `sudo dnf install ddcutil`. |
| `/dev/i2c-*` doesn't exist | Run `sudo modprobe i2c-dev`. If that helps, check that `/usr/lib/modules-load.d/ddcutil.conf` exists so the module loads at boot. |
| `Permission denied`, or ddcutil only works with `sudo` | Do [step 3 of the setup](#set-up-ddcutil-on-fedora), then restart. Check that `id` includes `i2c`. |
| Monitor shown under **Invalid display**, or no display found | Turn on DDC/CI in the monitor's menu. Connect the monitor directly to the computer instead of through a dock, adapter or KVM switch, because many of them don't pass DDC/CI through. A laptop's own screen never works over DDC/CI. |
| NVIDIA proprietary driver: I2C errors or no display found | Run `sudo cp /usr/share/ddcutil/data/nvidia-i2c.conf /etc/modprobe.d/`, then restart. |
| It worked, but stopped after changing cables or waking from sleep | Right-click the control and choose **Detect Monitors Again**. The extension also checks again by itself when a monitor is plugged in or wakes up. |
| The slider doesn't follow changes made with the monitor's buttons | The extension doesn't keep asking the monitor for its brightness. Choose **Detect Monitors Again** to update the slider. |
| Something else | Run `ddcutil environment` for a full check. Look up your monitor in [ddcutil's notes on specific monitors](https://github.com/rockowitz/ddcutil/wiki/Notes-on-Specific-Monitors). Read the extension's log in Settings → Extensions → View Logs, or run `turtle-ext logs org.turtleos.monitor-brightness`. |

## Development

`ddcutil.js` runs ddcutil and reads its output, and `extension.js` is the control and
its menu. Each change runs `ddcutil setvcp 10 <value> --bus <n> --noverify` in the
background, so the shell never waits on a monitor. Each monitor has its own queue, and
only the newest pending value is kept, so dragging the slider never builds a backlog.

Run the tests with `gjs -m tests/ddcutil-test.js`. They use `tests/fake-ddcutil`, a
stand-in that never touches a real monitor.

## Credits

Inspired by
[Brightness control using ddcutil](https://github.com/daitj/gnome-display-brightness-ddcutil)
for GNOME Shell, and built on [ddcutil](https://github.com/rockowitz/ddcutil) by Sanford
Rockowitz. Licensed under GPL-2.0-or-later. See `LICENSE`.
