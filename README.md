# Omaload

![Omaload at rest, under load, and with several graphics cards and disks](preview.png)

Minimal system stats for the Omarchy bar: CPU, GPU, RAM and disk at a glance, as four live
dials. No process list, no network, no graphs: just how hard the machine is working, and a
color when it's a lot.

- **Real time**: the dials move once a second while open.
- **Heavy for this machine**: the thin ring around each dial shows where heavy use
  starts, worked out from the hardware (below) rather than a fixed 80%.
- **Several disks or graphics cards** share a dial as arcs inside one another, each with
  its own color. The figure is the worst one's; they are never added up, since a full
  system disk beside an empty one is still a full disk.
- **In the theme's colors**, live. Some themes have a yellow that isn't yellow, or a red
  next to their accent, so the colors are checked to tell apart and mixed when they don't.
- **The bar icon** stays quiet until load has lasted ten seconds, then takes the color.
- Built from the shell's own panel, header and buttons, so it looks and moves like the
  built-in panels.

## Use

| | Does |
|---|---|
| Left click | Open / close the dials |
| Right click, or the button in the header | Open btop |
| Hover a dial | Temperature, or the space left; with several disks or cards, a line for each |
| Tab / Escape | Next panel / close |

`omarchy-shell io.github.rlimapro.omaload toggle` opens and closes it from a keybinding.

Settings: color the bar icon under lasting load (off, nothing is read while the dials are
closed), and show the disk dial.

## What counts as heavy

| | Heavy | Maxed |
|---|---|---|
| CPU | under 1.5 threads to spare (85% of 16 threads, 62% of 4) | under half a thread to spare |
| GPU | 80% | 95% |
| RAM | under 4 GB left, kept between 5% and 20% | under 1.5 GB, kept between 2% and 10% |
| Disk | under 50 GB left, kept between 3% and 15% | under 15 GB, kept between 1% and 5% |

CPU and GPU also change color within 10 °C of the limit the chip reports (95 °C when it
reports none). Levels follow an average of a few seconds, so a blip doesn't flash.

## How it reads

Straight from `/proc` and `/sys`, every second while open and every five while closed.
`bin/sensors` finds the files at startup and again as the dials open, at most once a
minute, so a card plugged in later shows up. `bin/disks` runs `df` every few minutes (every
30 seconds while open). Nothing is written, nothing leaves the machine, nothing needs root.

| Graphics | Load from |
|---|---|
| AMD | `gpu_busy_percent` |
| Intel (i915, xe) | time spent out of the idle state |
| NVIDIA | `nvidia-smi`, only while the dials are open |

A card that is powered down is left asleep. Without a readable one the dial is left out.
Only AMD has been tried on real hardware so far; Intel and NVIDIA only on simulated files.

The disk dial has an arc for each local filesystem of 2 GB or more, however often it's
mounted. Boot partitions, network shares and drives on USB stay out (an installer stick is
always full), unless the system runs from one. Past three, the three worst are drawn and
hovering lists them all. For ZFS the whole pool counts.

## Install

```bash
omarchy plugin add https://github.com/rlimapro/omaload.git
omarchy bar put io.github.rlimapro.omaload --section right
```

## Remove

```bash
omarchy plugin remove io.github.rlimapro.omaload
```

## Tests

```bash
node tests/load.test.js
```

## License

MIT
