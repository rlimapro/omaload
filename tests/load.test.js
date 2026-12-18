// node tests/load.test.js — exercises Load.js and bin/sensors without the shell.
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert")
const { execFileSync } = require("child_process")
const src = fs.readFileSync(path.join(__dirname, "..", "Load.js"), "utf8").replace(".pragma library", "")
const L = new Function(src + `; return { GIB, parseCpu, cpuThreads, cpuUse, parseMemory, parseDisks, diskName, parseTemperature, parsePercent,
  idleUse, parseNvidia, parseSensors, cpuLimits, gpuLimits, memoryLimits, diskLimits, heatLevel, emptyReading, nextReading,
  barLevel, worst, lead, drawn, table, percent, size, contrast, distance, levelColors, APART }`)()
let tests = 0
function test(name, fn) { fn(); tests++; console.log("ok -", name) }
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`)

test("processor use is the busy share between readings, disk waits aside", () => {
  const a = L.parseCpu("cpu  100 0 100 700 100 0 0 0 50 0\ncpu0 1 1 1 1\ncpu1 1 1 1 1\n")
  const b = L.parseCpu("cpu  150 0 120 720 110 0 0 0 80 0\n")
  near(L.cpuUse(a, b), 0.7)
  assert.strictEqual(L.cpuUse(null, b), -1)
  assert.strictEqual(L.cpuUse(b, b), -1)
  assert.strictEqual(L.parseCpu("nonsense"), null)
  assert.strictEqual(L.cpuThreads("cpu  1\ncpu0 1\ncpu1 1\nintr 5"), 2)
})

test("memory counts what programs can still get", () => {
  const m = L.parseMemory("MemTotal: 8000 kB\nMemFree: 10 kB\nMemAvailable: 6000 kB\n")
  assert.deepStrictEqual(m, { total: 8000 * 1024, free: 6000 * 1024 })
  assert.strictEqual(L.parseMemory(""), null)
})

const GB = 1e9
const disk = (source, type, used, free, external, target) => [source, type, used * GB, free * GB, external, target].join("\t")

test("each disk shows once, under its topmost mount", () => {
  const d = L.parseDisks([
    disk("/dev/mapper/root", "btrfs", 26, 481, 0, "/var/log"), disk("/dev/mapper/root", "btrfs", 26, 481, 0, "/"),
    disk("/dev/mapper/root", "btrfs", 26, 481, 0, "/home"), disk("/dev/sda1", "ext4", 900, 100, 0, "/mnt/My Games"),
    disk("/dev/sdb2", "fuseblk", 50, 50, 0, "/run/media/u/Windows")].join("\n"))
  assert.deepStrictEqual(d.map(x => [L.diskName(x.target), x.total / GB, x.free / GB]), [["", 507, 481], ["My Games", 1000, 100], ["Windows", 100, 50]])
})

test("boot partitions, sticks, images and made-up filesystems stay out", () => {
  const d = L.parseDisks([
    disk("/dev/nvme0n1p2", "ext4", 3, 0, 0, "/boot"), disk("/dev/nvme0n1p1", "vfat", 1, 2, 0, "/efi"), disk("tmpfs", "tmpfs", 1, 6, 0, "/tmp"),
    disk("/dev/sdc1", "ext4", 15, 0, 1, "/run/media/u/stick"), disk("/dev/loop0", "squashfs", 9, 0, 0, "/snap/x"), disk("overlay", "overlay", 9, 9, 0, "/var/lib/docker/x"),
    disk("/dev/sda9", "ext4", 0.4, 0.1, 0, "/recovery"), "rubbish", "a\tbtrfs\tx\ty\t0\t/"].join("\n"))
  assert.deepStrictEqual(d, [])
  assert.strictEqual(L.parseDisks(disk("/dev/sda2", "ext4", 9, 9, 1, "/")).length, 1)
  assert.strictEqual(L.parseDisks(disk("x", "constructor", 9, 9, 0, "/")).length, 0)
})

test("disk names are short and visible", () => {
  assert.strictEqual(L.diskName("/mnt/\u202Egames\u0007/"), "games")
  assert.strictEqual(L.diskName("/mnt/" + "x".repeat(80)).length, 18)
})

test("bin/disks sees through encryption to USB, and asks ZFS for the whole pool", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "disks-")), bin = path.join(root, "bin")
  const dir = d => fs.mkdirSync(path.join(root, d), { recursive: true })
  for (const d of ["bin", "sys/class/block", "sys/devices/pci0/nvme0n1/nvme0n1p1", "sys/devices/pci0/usb2/sdb/sdb1", "sys/devices/virtual/secret/slaves", "sys/devices/pci0/sdd/sdd1"]) dir(d)
  const link = (to, at) => fs.symlinkSync(path.join(root, to), path.join(root, at))
  link("sys/devices/pci0/nvme0n1/nvme0n1p1", "sys/class/block/zz0p1"); link("sys/devices/pci0/usb2/sdb/sdb1", "sys/class/block/zzb1")
  link("sys/devices/virtual/secret", "sys/class/block/zzsecret"); link("sys/devices/pci0/usb2/sdb/sdb1", "sys/devices/virtual/secret/slaves/zzb1")
  link("sys/devices/pci0/sdd/sdd1", "sys/class/block/zzd1"); fs.writeFileSync(path.join(root, "sys/devices/pci0/sdd/removable"), "1\n")
  const sh = (name, text) => fs.writeFileSync(path.join(bin, name), "#!/bin/bash\n" + text, { mode: 0o755 })
  sh("df", `cat <<'E'
Filesystem Type Used Avail Mounted on
/dev/zz0p1 ext4 5000000000 6000000000 /
/dev/zzb1 ext4 5000000000 6000000000 /mnt/usb
/dev/zzsecret ext4 5000000000 6000000000 /mnt/my vault
/dev/zzd1 ext4 5000000000 6000000000 /mnt/card
tank/data/home zfs 1000000000 6000000000 /tank
efivarfs efivarfs - - /sys/firmware/efi
E`)
  sh("zfs", `[[ "\${@: -1}" == tank ]] && printf '30000000000\t6000000000\n'`)
  const out = execFileSync(path.join(__dirname, "..", "bin", "disks"), { env: { ...process.env, SENSORS_ROOT: root, PATH: bin + ":" + process.env.PATH }, encoding: "utf8" })
  fs.rmSync(root, { recursive: true })
  const rows = out.trim().split("\n").map(l => l.split("\t"))
  assert.deepStrictEqual(rows.map(r => r[4]), ["0", "1", "1", "1", "0"])
  assert.strictEqual(rows[2][5], "/mnt/my vault")
  assert.deepStrictEqual(rows[4].slice(0, 4), ["tank", "zfs", "30000000000", "6000000000"])
})

test("odd sensor readings are dropped", () => {
  assert.strictEqual(L.parseTemperature("50625\n"), 50.625)
  for (const bad of ["", "-1", "0", "999999", "x", undefined]) assert.strictEqual(L.parseTemperature(bad), 0)
  assert.strictEqual(L.parsePercent("37\n"), 0.37)
  for (const bad of ["", "-5", "x", undefined]) assert.strictEqual(L.parsePercent(bad), -1)
})

test("intel idle counters and nvidia-smi", () => {
  near(L.idleUse(1000, 1750, 1000), 0.25)
  assert.strictEqual(L.idleUse(2000, 10, 1000), -1)
  assert.strictEqual(L.idleUse(-1, 10, 1000), -1)
  assert.deepStrictEqual(L.parseNvidia("00000000:01:00.0, 12, 40\n00000000:0A:00.0, 88, 71\n"),
    { "0000:01:00.0": { use: 0.12, temperature: 40 }, "0000:0a:00.0": { use: 0.88, temperature: 71 } })
  assert.deepStrictEqual(L.parseNvidia("00000000:01:00.0, [N/A], [N/A]\nNVIDIA-SMI has failed"), {})
})

test("limits come from the machine's own size", () => {
  near(L.cpuLimits(16).busy, 0.85); near(L.cpuLimits(16).maxed, 0.95)
  near(L.cpuLimits(4).busy, 0.625); near(L.cpuLimits(4).maxed, 0.875)
  near(L.memoryLimits(8 * L.GIB).busy, 0.8)
  near(L.memoryLimits(64 * L.GIB).busy, 0.9375)
  near(L.diskLimits(128 * L.GIB).busy, 0.85)
  near(L.diskLimits(1000 * L.GIB).busy, 0.95)
  near(L.diskLimits(8000 * L.GIB).maxed, 0.99)
  near(L.memoryLimits(256 * L.GIB).busy, 0.95)
  for (const n of [1, 2, 4, 8, 16, 32, 128]) assert.ok(L.cpuLimits(n).busy < L.cpuLimits(n).maxed)
  for (const n of [1, 2, 4, 8, 12, 16, 32, 64, 256, 4000]) for (const f of [L.memoryLimits, L.diskLimits]) {
    const l = f(n * L.GIB); assert.ok(l.busy < l.maxed && l.maxed < 1 && l.busy > 0.5)
  }
})

test("figures read naturally", () => {
  assert.deepStrictEqual([0, 0.004, 0.416, 0.995, 0.9996, 1].map(L.percent), [0, 0, 42, 99, 100, 100])
  const s = (n, b) => { const x = L.size(n, b); return x.value.toFixed(x.decimals) + x.unit }
  assert.deepStrictEqual([0.5 * L.GIB, 11.02 * L.GIB, 1024 * L.GIB].map(n => s(n, 1024)), ["0.5GB", "11GB", "1TB"])
  assert.deepStrictEqual([40e9, 999e9, 1920e9, 0].map(n => s(n, 1000)), ["40GB", "999GB", "1.9TB", "0GB"])
})

test("heat counts from the chip's own limit", () => {
  assert.strictEqual(L.heatLevel(60, 100), 0)
  assert.strictEqual(L.heatLevel(91, 100), 1)
  assert.strictEqual(L.heatLevel(98, 100), 2)
  assert.strictEqual(L.heatLevel(93, 0), 2)
  assert.strictEqual(L.heatLevel(0, 100), 0)
})

test("a blip doesn't raise the level, lasting load does, and it lets go late", () => {
  const limit = { busy: 0.85, maxed: 0.95 }
  let r = L.nextReading(L.emptyReading(), 0.1, limit, 0, 100, 0)
  r = L.nextReading(r, 1, limit, 0, 101, 1)
  assert.strictEqual(r.level, 0)
  let t = 101
  while (r.level < 2 && t < 130) { t++; r = L.nextReading(r, 1, limit, 0, t, 1) }
  assert.ok(t >= 104 && t <= 112, "maxed after " + (t - 101) + "s")
  const started = r.since
  r = L.nextReading(Object.assign({}, r, { average: 0.92 }), 0.92, limit, 0, t + 1, 1)
  assert.strictEqual(r.level, 2)
  assert.strictEqual(r.since, started)
  r = L.nextReading(Object.assign({}, r, { average: 0.3 }), 0.3, limit, 0, t + 2, 1)
  assert.deepStrictEqual([r.level, r.since], [0, 0])
  r = L.nextReading(r, 0.3, limit, 1, t + 3, 1)
  assert.deepStrictEqual([r.level, r.hot], [1, true])
  assert.strictEqual(L.nextReading(r, -1, limit, 0, t, 1).use, -1)
})

test("the bar waits, and ignores a disk that is only filling up", () => {
  const at = (level, since) => [{ reading: { level, since, use: 0.5 } }]
  assert.strictEqual(L.barLevel({ cpu: at(2, 95) }, 100), 0)
  assert.strictEqual(L.barLevel({ cpu: at(2, 90) }, 100), 2)
  assert.strictEqual(L.barLevel({ disk: at(1, 10), memory: at(0, 0), gpu: [] }, 100), 0)
  assert.strictEqual(L.barLevel({ disk: [...at(0, 0), ...at(2, 10)] }, 100), 2)
  assert.strictEqual(L.worst({ cpu: at(1, 1), gpu: [], memory: at(2, 1), disk: at(2, 1) }, ["cpu", "gpu", "memory", "disk"]), "memory")
  assert.strictEqual(L.worst({ cpu: at(0, 0) }, ["cpu", "gpu"]), "")
})

test("a dial speaks for its worst item and draws three, in a steady order", () => {
  const item = (id, level, use) => ({ id, reading: { level, use } })
  const four = [item("a", 0, 0.9), item("b", 2, 0.97), item("c", 0, 0.1), item("d", 1, 0.88)]
  assert.strictEqual(L.lead(four).id, "b")
  assert.deepStrictEqual(L.drawn(four).map(x => x.id), ["a", "b", "d"])
  assert.strictEqual(L.drawn(four.slice(0, 2)).length, 2)
  assert.strictEqual(L.lead([]), null)
  assert.strictEqual(L.table([["a", "5%", "x"], ["long", "100%", "yy"]]), "a       5%  x\nlong  100%  yy")
})

test("sensors are found in a made-up /sys, and junk lines are not", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sensors-"))
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text + "\n") }
  put("sys/class/hwmon/hwmon0/name", "acpitz"); put("sys/class/hwmon/hwmon0/temp1_input", "40000")
  put("sys/class/hwmon/hwmon3/name", "coretemp"); put("sys/class/hwmon/hwmon3/temp1_input", "60000"); put("sys/class/hwmon/hwmon3/temp1_crit", "100000")
  put("sys/class/drm/card0/gt/gt0/rc6_residency_ms", "5")
  put("sys/class/drm/card1/device/vendor", "0x1002"); put("sys/class/drm/card0/device/vendor", "0x8086"); put("sys/class/drm/card2/device/vendor", "0x8086")
  put("sys/class/drm/card1/device/gpu_busy_percent", "7"); put("sys/class/drm/card1/device/power/runtime_status", "suspended")
  put("sys/class/drm/card1/device/hwmon/hwmon5/temp1_input", "50000"); put("sys/class/drm/card1/device/hwmon/hwmon5/temp1_crit", "110000")
  put("sys/class/drm/card2/device/tile0/gt0/gtidle/idle_residency_ms", "9")
  put("sys/class/drm/card1-DP-1/status", "connected")
  const found = L.parseSensors(execFileSync(path.join(__dirname, "..", "bin", "sensors"), { env: { ...process.env, SENSORS_ROOT: root }, encoding: "utf8" }))
  fs.rmSync(root, { recursive: true })
  assert.ok(found.cpuTemperature.endsWith("hwmon3/temp1_input"))
  assert.strictEqual(found.cpuLimit, 100)
  assert.deepStrictEqual(found.gpus.map(g => g.kind), ["idle", "busy", "idle"])
  assert.deepStrictEqual(found.gpus.map(g => g.name), ["Intel 1", "AMD", "Intel 2"])
  assert.strictEqual(new Set(found.gpus.map(g => g.id)).size, 3)
  assert.strictEqual(found.gpus[1].limit, 110)
  assert.ok(found.gpus[1].power.endsWith("card1/device/power/runtime_status"))
  assert.deepStrictEqual(L.parseSensors("gpu\tbusy\t\t../etc\t\t\ngpu\tweird\t/a\t/b\t\t\n\nx").gpus, [])
})

test("level colors tell apart in every theme installed", () => {
  const hex = h => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 })
  const base = (process.env.OMARCHY_PATH || "/usr/share/omarchy") + "/themes"
  const names = fs.existsSync(base) ? fs.readdirSync(base).filter(n => fs.existsSync(`${base}/${n}/colors.toml`)) : []
  for (const name of names) {
    const toml = fs.readFileSync(`${base}/${name}/colors.toml`, "utf8")
    const pick = (...keys) => { for (const k of keys) { const m = new RegExp(`^${k}\\s*=\\s*["'](#[0-9a-fA-F]{6})`, "m").exec(toml); if (m) return hex(m[1]) } throw Error(name + " " + keys) }
    const bg = pick("background", "color0")
    const c = L.levelColors(pick("foreground", "color7"), bg, pick("accent", "color4"), pick("yellow", "color3"), pick("red", "color1"))
    const gaps = [L.distance(c[0], c[1]), L.distance(c[1], c[2]), L.distance(c[0], c[2])].map(x => x.toFixed(2))
    const css = c.map(x => "#" + [x.r, x.g, x.b].map(v => Math.round(v * 255).toString(16).padStart(2, "0")).join(""))
    console.log("   ", name.padEnd(18), css.join(" "), gaps.join(" "), c.map(x => L.contrast(x, bg).toFixed(1)).join(" "))
    assert.ok(gaps.every(g => g >= 0.2), name + " " + gaps)
  }
})
console.log(tests + " tests passed")
