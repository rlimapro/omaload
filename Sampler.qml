import QtQuick
import Quickshell
import Quickshell.Io
import "Load.js" as Load

// Reads how hard the machine is working, straight from /proc and /sys. The
// only processes it starts are bin/sensors, bin/disks now and then, and, with
// an NVIDIA card, nvidia-smi while `detailed`.
QtObject {
  id: root

  property bool running: false
  // Somebody is looking: once a second rather than once every five.
  property bool detailed: false
  property bool withDisk: true

  readonly property var order: ["cpu", "gpu", "memory", "disk"]
  // By kind, an item per piece of hardware (see Load.js):
  // { id, name, reading, limits, temperature, space, asleep }.
  property var groups: ({ cpu: [], gpu: [], memory: [], disk: [] })
  property int barLevel: 0

  property var disks: []
  readonly property bool hasGpu: sensors.gpus.length > 0

  property var sensors: ({ cpuTemperature: "", cpuLimit: 0, gpus: [] })

  // A kernel file, read afresh on every call. They are a few bytes to a few
  // kilobytes made up on the spot, so reading them inline costs microseconds.
  component KernelFile: FileView {
    printErrors: false
    preload: false
    blockAllReads: true
    function read() {
      if (!path) return ""
      reload()
      return text()
    }
  }

  readonly property KernelFile statFile: KernelFile { path: "/proc/stat" }
  readonly property KernelFile memoryFile: KernelFile { path: "/proc/meminfo" }
  readonly property KernelFile heatFile: KernelFile { path: root.sensors.cpuTemperature }

  readonly property Instantiator gpus: Instantiator {
    model: root.sensors.gpus
    delegate: QtObject {
      id: gpu
      required property var modelData
      property real counter: -1
      property double countedAt: 0
      readonly property KernelFile power: KernelFile { path: gpu.modelData.power }
      readonly property KernelFile load: KernelFile { path: gpu.modelData.load }
      readonly property KernelFile heat: KernelFile { path: gpu.modelData.temperature }

      // A card that is powered down is at rest, and asking it anything else
      // would wake it.
      function sample(now) {
        if (power.read().trim() === "suspended") { counter = -1; return { use: 0, temperature: 0, asleep: true } }
        if (modelData.kind === "nvidia") {
          if (root.detailed) root.nvidiaAwake.push(modelData.slot)
          return root.detailed && root.nvidiaFigures[modelData.slot] || { use: -1, temperature: 0 }
        }
        var use = -1
        if (modelData.kind === "busy") use = Load.parsePercent(load.read())
        else {
          var text = load.read().trim(), next = /^\d+$/.test(text) ? Number(text) : -1
          use = Load.idleUse(counter, next, now - countedAt)
          counter = next
          countedAt = now
        }
        return { use: use, temperature: Load.parseTemperature(heat.read()) }
      }
    }
  }

  // ------------------------------------------------------------ processes
  function script(name) { return Qt.resolvedUrl("bin/" + name).toString().replace(/^file:\/\//, "") }

  // Looked for again now and then as the dials open: a card can be plugged in.
  property double sensorsReadAt: 0
  property string sensorsText: ""
  function findSensors() {
    if (sensorFinder.running || Math.abs(Date.now() - sensorsReadAt) < 60000) return
    sensorsReadAt = Date.now()
    sensorFinder.running = true
  }
  Component.onCompleted: findSensors()
  readonly property Process sensorFinder: Process {
    command: [root.script("sensors")]
    stdout: StdioCollector {
      onStreamFinished: {
        if (text === root.sensorsText) return
        root.sensorsText = text
        root.sensors = Load.parseSensors(text)
      }
    }
  }

  property double diskReadAt: 0
  readonly property Process diskReader: Process {
    command: [root.script("disks")]
    stdout: StdioCollector { onStreamFinished: root.disks = Load.parseDisks(text) }
  }

  // nvidia-smi is slow to start, so a figure is the one asked for last time.
  // Only the cards that are awake are asked about: asking wakes the others.
  property var nvidiaFigures: ({})
  property var nvidiaAwake: []
  readonly property Process nvidiaReader: Process {
    stdout: StdioCollector { onStreamFinished: root.nvidiaFigures = Load.parseNvidia(text) }
  }
  function askNvidia() {
    if (nvidiaAwake.length === 0 || nvidiaReader.running) return
    nvidiaReader.command = ["timeout", "5", "nvidia-smi", "-i", nvidiaAwake.join(","),
      "--query-gpu=pci.bus_id,utilization.gpu,temperature.gpu", "--format=csv,noheader,nounits"]
    nvidiaReader.running = true
  }

  // ------------------------------------------------------------ sampling
  property var lastCpu: null
  property double sampledAt: 0

  function sample() {
    var now = Date.now()
    // Too soon after the last one for a difference to mean anything.
    if (now - sampledAt < 400 && now >= sampledAt) return
    var elapsed = sampledAt > 0 ? (now - sampledAt) / 1000 : 0
    sampledAt = now

    var t = now / 1000, next = { cpu: [], gpu: [], memory: [], disk: [] }, last = {}
    for (var kind in groups) groups[kind].forEach(function(item) { last[item.id] = item.reading })
    function add(kind, id, name, use, limits, heat, more) {
      var item = { id: id, name: name, limits: limits, temperature: 0, space: null, asleep: false }
      for (var key in more) item[key] = more[key]
      item.reading = Load.nextReading(last[id] || Load.emptyReading(), use, limits, heat, t, elapsed)
      next[kind].push(item)
    }
    function used(space) { return 1 - space.free / space.total }

    var stat = statFile.read(), cpu = Load.parseCpu(stat), heat = Load.parseTemperature(heatFile.read())
    add("cpu", "cpu", "", Load.cpuUse(lastCpu, cpu), Load.cpuLimits(Load.cpuThreads(stat)),
        Load.heatLevel(heat, sensors.cpuLimit), { temperature: heat })
    if (cpu) lastCpu = cpu

    nvidiaAwake = []
    for (var i = 0; i < gpus.count; i++) {
      var gpu = gpus.objectAt(i)
      if (!gpu) continue
      var g = gpu.sample(now)
      add("gpu", gpu.modelData.id, gpu.modelData.name, g.use, Load.gpuLimits(),
          Load.heatLevel(g.temperature, gpu.modelData.limit), { temperature: g.temperature, asleep: g.asleep === true })
    }
    askNvidia()

    var memory = Load.parseMemory(memoryFile.read())
    if (memory) add("memory", "memory", "", used(memory), Load.memoryLimits(memory.total), 0, { space: memory })

    if (withDisk) disks.forEach(function(disk) {
      add("disk", disk.id, Load.diskName(disk.target), used(disk), Load.diskLimits(disk.total), 0, { space: disk })
    })
    if (withDisk && !diskReader.running && Math.abs(now - diskReadAt) > (detailed ? 30000 : 300000)) {
      diskReadAt = now
      diskReader.running = true
    }

    groups = next
    barLevel = Load.barLevel(next, t)
  }

  // The disks are read out of step with the rest; show them as they land.
  onDisksChanged: Qt.callLater(sample)
  onDetailedChanged: if (detailed) { findSensors(); sample() }
  onRunningChanged: if (!running) barLevel = 0

  readonly property Timer ticker: Timer {
    interval: root.detailed ? 1000 : 5000
    repeat: true
    running: root.running || root.detailed
    triggeredOnStart: true
    onTriggered: root.sample()
  }
}
