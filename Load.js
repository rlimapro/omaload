// Pure functions behind the dials: parse what the kernel reports, work out
// what counts as heavy use on this machine, and pick readable colors from the
// theme. No QML here, so it can be tested with node (see tests/).
.pragma library

var GIB = 1024 * 1024 * 1024
var CALM = 0, BUSY = 1, MAXED = 2

function clamp(x, lo, hi) { return Math.max(lo, Math.min(hi, x)) }

// ------------------------------------------------------------ parsing

// The first line of /proc/stat, in ticks since boot. Waiting on a disk is
// idle time as far as the processor goes. Null when it doesn't read.
function parseCpu(text) {
  var m = /^cpu\s+([\d ]+)/.exec(String(text || ""))
  if (!m) return null
  var f = m[1].trim().split(/\s+/).map(Number)
  if (f.length < 4) return null
  // user nice system idle iowait irq softirq steal; guest time is in user.
  var total = 0
  for (var i = 0; i < Math.min(8, f.length); i++) total += f[i]
  var idle = f[3] + (f[4] || 0)
  return { busy: total - idle, total: total }
}

function cpuThreads(text) {
  var m = String(text || "").match(/^cpu\d+ /gm)
  return m ? m.length : 1
}

// Share of the processor used between two readings, or -1.
function cpuUse(before, after) {
  if (!before || !after || after.total <= before.total) return -1
  return clamp((after.busy - before.busy) / (after.total - before.total), 0, 1)
}

// What programs can still get counts, not what is nominally free: the kernel
// gives its caches back on demand.
function parseMemory(text) {
  var total = /^MemTotal:\s+(\d+) kB/m.exec(String(text || ""))
  var free = /^MemAvailable:\s+(\d+) kB/m.exec(String(text || ""))
  if (!total || !free || !(Number(total[1]) > 0)) return null
  return { total: Number(total[1]) * 1024, free: Math.min(Number(free[1]), Number(total[1])) * 1024 }
}

// Filesystems that hold people's files, as opposed to the ones the system
// makes up, or boots from.
var FILESYSTEMS = { ext2: 1, ext3: 1, ext4: 1, btrfs: 1, xfs: 1, f2fs: 1, bcachefs: 1, zfs: 1, jfs: 1,
  ntfs: 1, ntfs3: 1, fuseblk: 1, exfat: 1, hfsplus: 1, apfs: 1 }
var SMALLEST_DISK = 2e9

// What bin/disks lists, made into the disks to show: one per filesystem however
// often it's mounted, and no boot partitions. External drives are left out, as
// an installer stick is always full, unless the system itself runs from one.
function parseDisks(text) {
  var bySource = {}, out = []
  String(text || "").split("\n").slice(0, 400).forEach(function(line) {
    var f = line.split("\t")
    if (f.length < 6 || !FILESYSTEMS.hasOwnProperty(f[1])) return
    var used = Number(f[2]), free = Number(f[3]), target = f.slice(5).join(" ")
    if (!(used >= 0) || !(free >= 0) || used + free < SMALLEST_DISK || target.charAt(0) !== "/") return
    if (/^\/(boot|efi)(\/|$)/.test(target)) return
    if (f[4] === "1" && target !== "/" && target !== "/home") return
    var disk = { id: "disk:" + f[0], target: target, total: used + free, free: free }
    var known = bySource["$" + f[0]]
    if (!known) { bySource["$" + f[0]] = disk; out.push(disk) }
    // Named after its topmost mount.
    else if (target.length < known.target.length) known.target = target
  })
  out.sort(function(a, b) { return a.target < b.target ? -1 : a.target > b.target ? 1 : 0 })
  return out
}

// The last part of a mount point, "" for the system's own. Text from outside:
// kept short and free of anything invisible.
var MAX_NAME = 18
function diskName(target) {
  var name = String(target || "").replace(/\/+$/, "").replace(/^.*\//, "")
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069]/g, "").trim()
  return name.length > MAX_NAME ? name.slice(0, MAX_NAME - 1) + "…" : name
}

// Millidegrees from hwmon, as degrees; 0 when there is no sensible reading.
function parseTemperature(text) {
  var n = Number(String(text || "").trim())
  return isFinite(n) && n > 1000 && n < 150000 ? n / 1000 : 0
}

function parsePercent(text) {
  var s = String(text || "").trim()
  return /^\d{1,3}$/.test(s) ? clamp(Number(s) / 100, 0, 1) : -1
}

// Intel counts the milliseconds its graphics slept rather than worked.
function idleUse(before, after, elapsedMs) {
  if (!(before >= 0) || !(after >= before) || !(elapsedMs > 0)) return -1
  return clamp(1 - (after - before) / elapsedMs, 0, 1)
}

// nvidia-smi writes a longer PCI domain than the kernel does.
function slotKey(slot) {
  var m = /([0-9a-f]{4}):([0-9a-f]{2}:[0-9a-f]{2}\.[0-9a-f])\s*$/i.exec(String(slot || ""))
  return m ? (m[1] + ":" + m[2]).toLowerCase() : ""
}

// "slot, utilization, temperature" per card from nvidia-smi, by slot.
function parseNvidia(text) {
  var out = {}
  String(text || "").split("\n").forEach(function(line) {
    var m = /^\s*([0-9A-Fa-f:.]+)\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/.exec(line)
    if (m && slotKey(m[1])) out[slotKey(m[1])] = { use: clamp(Number(m[2]) / 100, 0, 1), temperature: Number(m[3]) }
  })
  return out
}

var VENDORS = { "0x1002": "AMD", "0x8086": "Intel", "0x10de": "NVIDIA" }

// What bin/sensors found, one tab-separated line each. Cards are named after
// their maker, numbered when one made several.
function parseSensors(text) {
  var out = { cpuTemperature: "", cpuLimit: 0, gpus: [] }
  function path(p) { return /^\/[\w\/.:+-]+$/.test(p || "") && p.indexOf("..") < 0 ? p : "" }
  String(text || "").split("\n").forEach(function(line) {
    var f = line.split("\t")
    if (f[0] === "cpu") {
      out.cpuTemperature = path(f[1])
      out.cpuLimit = parseTemperature(f[2])
    } else if (f[0] === "gpu" && /^(busy|idle|nvidia)$/.test(f[1]) && out.gpus.length < 8) {
      var gpu = { kind: f[1], power: path(f[2]), load: path(f[3]), temperature: path(f[4]), limit: parseTemperature(f[5]),
                  maker: VENDORS[f[6]] || "GPU", slot: slotKey(f[7]) }
      if (gpu.kind === "nvidia" || gpu.load) out.gpus.push(gpu)
    }
  })
  out.gpus.forEach(function(gpu, i) {
    var same = out.gpus.filter(function(g) { return g.maker === gpu.maker })
    gpu.name = same.length > 1 ? gpu.maker + " " + (same.indexOf(gpu) + 1) : gpu.maker
    gpu.id = "gpu:" + (gpu.slot || i)
  })
  return out
}

// ------------------------------------------------------------ what is heavy
//
// A fixed "80%" means little: it leaves 3 threads free on a 16-thread
// processor and less than one on a 4-thread one, or 13 GB free out of 64 and
// 1.6 out of 8. The limits come from what is left over on this machine.

// Between bounds, so that neither a tiny machine nor a huge one gets a silly one.

function limits(busy, maxed) { return { busy: busy, maxed: maxed } }

// Heavy with fewer than a thread and a half to spare, maxed with under half.
function cpuLimits(threads) {
  var n = Math.max(1, threads || 1)
  return limits(1 - clamp(1.5 / n, 0.15, 0.4), 1 - clamp(0.5 / n, 0.05, 0.15))
}

function gpuLimits() { return limits(0.8, 0.95) }

function memoryLimits(total) {
  if (!(total > 0)) return limits(0.8, 0.9)
  return limits(1 - clamp(4 * GIB / total, 0.05, 0.2), 1 - clamp(1.5 * GIB / total, 0.02, 0.1))
}

function diskLimits(total) {
  if (!(total > 0)) return limits(0.85, 0.95)
  return limits(1 - clamp(50 * GIB / total, 0.03, 0.15), 1 - clamp(15 * GIB / total, 0.01, 0.05))
}

// How near a chip is to the temperature it protects itself at: its own limit
// where it reports one. 0 when either is unknown.
function heatLevel(temperature, limit) {
  if (!(temperature > 0)) return CALM
  var top = limit > 50 ? limit : 95
  return temperature >= top - 3 ? MAXED : temperature >= top - 10 ? BUSY : CALM
}

// ------------------------------------------------------------ levels

// A level follows a short average, so a blip doesn't flash the dial, and only
// drops once use is clearly back under the limit.
var SMOOTH_SECONDS = 3
var SLACK = 0.04

function emptyReading() { return { use: -1, average: -1, level: CALM, hot: false, since: 0 } }

// since: when the reading left CALM, in seconds; 0 while calm.
function nextReading(last, use, limit, heat, now, elapsed) {
  if (!(use >= 0)) return emptyReading()
  var k = last.average < 0 ? 1 : 1 - Math.exp(-Math.max(0, elapsed) / SMOOTH_SECONDS)
  var average = last.average < 0 ? use : last.average + (use - last.average) * k
  function over(line, at) { return average >= line - (last.level >= at ? SLACK : 0) }
  var byUse = over(limit.maxed, MAXED) ? MAXED : over(limit.busy, BUSY) ? BUSY : CALM
  var level = Math.max(byUse, heat || CALM)
  return { use: use, average: average, level: level, hot: (heat || CALM) > byUse,
           since: level === CALM ? 0 : last.since > 0 ? last.since : now }
}

// ------------------------------------------------------------ groups
//
// A dial stands for a kind of hardware and holds an item per piece of it, each
// { id, name, reading, ... }. They are never added up: a full system disk
// beside an empty one is a full disk.

// The item a dial speaks for: the highest level, then the most used.
function lead(items) {
  var best = null
  for (var i = 0; i < items.length; i++) {
    var r = items[i].reading
    if (!best || r.level > best.reading.level || (r.level === best.reading.level && r.use > best.reading.use)) best = items[i]
  }
  return best
}

// The ones there is room to draw, worst first in the choosing, but kept in
// their own order so that an arc doesn't change places.
var MAX_ARCS = 3
function drawn(items) {
  if (items.length <= MAX_ARCS) return items
  var rest = items.slice(), keep = []
  while (keep.length < MAX_ARCS) {
    var next = lead(rest)
    keep.push(next)
    rest.splice(rest.indexOf(next), 1)
  }
  return items.filter(function(item) { return keep.indexOf(item) >= 0 })
}

// The bar only speaks up for load that lasts. A disk stays full for weeks, so
// it counts there only once it's nearly out of room.
var BAR_SECONDS = 10
function barLevel(groups, now) {
  var level = CALM
  for (var kind in groups) groups[kind].forEach(function(item) {
    var r = item.reading
    if (r.level === CALM || now - r.since < BAR_SECONDS) return
    if (kind === "disk" && r.level < MAXED) return
    level = Math.max(level, r.level)
  })
  return level
}

// The kind to name under the title: the worst, earlier ones first.
function worst(groups, order) {
  var name = "", level = CALM
  for (var i = 0; i < order.length; i++) {
    var item = lead(groups[order[i]] || [])
    if (item && item.reading.level > level) { level = item.reading.level; name = order[i] }
  }
  return name
}

// Whole percents, where full means full: 99.6% isn't 100%.
function percent(use) {
  var n = Math.round(Math.max(0, use) * 100)
  return n === 100 && use < 0.9995 ? 99 : n
}

// A size in GB, or in TB from 1 TB up. base is 1000 or 1024.
function size(bytes, base) {
  var unit = Math.pow(base, 3), name = "GB"
  if (bytes >= unit * base) { unit *= base; name = "TB" }
  var n = Math.round(bytes / unit * 10) / 10
  return { value: n, decimals: n < 10 && n !== Math.round(n) ? 1 : 0, unit: name }
}

// Lines of cells as columns, for a tooltip in the bar's fixed-width font.
function table(lines) {
  var widths = []
  lines.forEach(function(cells) { cells.forEach(function(c, i) { widths[i] = Math.max(widths[i] || 0, c.length) }) })
  return lines.map(function(cells) {
    return cells.map(function(c, i) {
      var pad = new Array(widths[i] - c.length + 1).join(" ")
      return i === 1 ? pad + c : i === cells.length - 1 ? c : c + pad
    }).join("  ").replace(/ +$/, "")
  }).join("\n")
}

// ------------------------------------------------------------ colors
//
// Themes name a red and a yellow, but not all of them are: a theme's yellow
// can be a dim purple, its red the same shade as its accent. The three level
// colors come from the theme, and are checked to tell apart.

function luminance(c) {
  function lin(v) { return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b)
}

function contrast(a, b) {
  var x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

// Weighted so it roughly follows the eye; black to white is about 3.
function distance(a, b) {
  var m = (a.r + b.r) / 2, r = a.r - b.r, g = a.g - b.g, bl = a.b - b.b
  return Math.sqrt((2 + m) * r * r + 4 * g * g + (3 - m) * bl * bl)
}

// Degrees, or -1 for a grey.
function hue(c) {
  var hi = Math.max(c.r, c.g, c.b), lo = Math.min(c.r, c.g, c.b), d = hi - lo
  if (d < 0.12) return -1
  var h = hi === c.r ? (c.g - c.b) / d : hi === c.g ? 2 + (c.b - c.r) / d : 4 + (c.r - c.g) / d
  return (h * 60 + 360) % 360
}

function blend(a, b, t) {
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t }
}

var APART = 0.45

// [calm, busy, maxed] for a theme's colors, each with r, g, b from 0 to 1.
function levelColors(foreground, background, accent, warning, urgent) {
  var calm = distance(accent, urgent) >= APART && contrast(accent, background) >= 2.5 ? accent : foreground
  var h = hue(warning)
  var yellow = h >= 20 && h <= 75 && contrast(warning, background) >= 1.8
    && distance(warning, urgent) >= APART && distance(warning, calm) >= APART
  return [calm, yellow ? warning : blend(calm, urgent, 0.5), urgent]
}
