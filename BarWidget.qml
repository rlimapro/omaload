import QtQuick
import Quickshell
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Load.js" as Load

// Processor, graphics, memory and disk as four dials.
//
// The bar shows a gauge, which takes the level's color once heavy use has
// lasted. Left click opens the dials, right click opens btop.
BarWidget {
  id: root
  moduleName: "io.github.rlimapro.omaload"
  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  readonly property bool colorIcon: setting("colorIcon", true) !== false
  readonly property bool showDisk: setting("showDisk", true) !== false

  Sampler {
    id: sampler
    // With the dials closed there is only the icon's color to keep up, and
    // nothing at all behind a locked screen.
    running: root.colorIcon && !(root.bar && root.bar.sessionLocked)
    detailed: root.popupOpen
    withDisk: root.showDisk
  }

  function levelColorsOn(background) {
    var c = Load.levelColors(Commons.Color.popups.text, background, Commons.Color.accent, Commons.Color.warning, Commons.Color.urgent)
    return c.map(function(x) { return Qt.rgba(x.r, x.g, x.b, 1) })
  }
  readonly property var levelColors: levelColorsOn(Commons.Color.popups.background)

  readonly property var names: sampler.order.filter(function(name) {
    return name === "gpu" ? sampler.hasGpu : name === "disk" ? root.showDisk : true
  })

  // ------------------------------------------------------------ words
  readonly property string statusText: {
    var name = Load.worst(sampler.groups, names)
    if (!name) return strings.t("status.calm")
    var r = Load.lead(sampler.groups[name]).reading
    return strings.t("status." + name + "." + (r.hot ? "hot" : r.level > 1 ? "maxed" : "busy"))
  }

  function percentText(use) { return use < 0 ? "–" : Commons.I18n.formatNumber(Load.percent(use)) + "%" }

  function itemDetail(kind, item) {
    if (item.asleep) return strings.t("detail.asleep")
    if (item.temperature > 0) return strings.t("detail.temperature").arg(Commons.I18n.formatNumber(Math.round(item.temperature)))
    if (!item.space) return ""
    // Memory is sold in powers of two, disks in powers of ten.
    var base = kind === "memory" ? 1024 : 1000
    var free = Load.size(item.space.free, base), total = Load.size(item.space.total, base)
    function figure(f) { return Commons.I18n.formatNumber(f.value, f.decimals) }
    // The unit once when both share it: "194 of 510 GB", "40 GB of 8 TB".
    return strings.t("detail.free").arg(figure(free) + (free.unit === total.unit ? "" : " " + free.unit))
      .arg(figure(total)).arg(total.unit)
  }

  // What hovering a dial says; with more than one item, a line for each.
  function detailOf(kind) {
    var items = sampler.groups[kind]
    if (items.length === 1) return itemDetail(kind, items[0])
    return Load.table(items.map(function(item) {
      return [item.name || strings.t("name.system"),
              root.percentText(item.reading.use),
              root.itemDetail(kind, item)]
    }))
  }

  function openDetails() {
    close()
    if (bar) bar.run("omarchy-launch-or-focus-tui btop")
  }

  // ------------------------------------------------------------ popup
  property bool popupOpen: false
  readonly property bool opened: popupOpen
  function open() {
    // The first time its window maps, the content can settle by a pixel, and
    // the panel then reports its own card before reading the last one's: it
    // would morph from itself. So the last card is read here and put back.
    var last = bar ? bar.popoutCardFor(root) : null
    popupOpen = true
    if (last && popup.popoutSwitching && popup.screen && popup.screen.name === last.screen)
      popup.morphFrom = Qt.rect(last.x, last.y, last.width, last.height)
  }
  function close() { popupOpen = false }
  function toggle() { if (popupOpen) close(); else open() }

  // The bar calls this instead of close() when another panel takes over, and
  // KeyboardPanel reads the flag back off its owner.
  property bool popoutSwitchClosing: false
  function closeForPopoutSwitch() {
    popoutSwitchClosing = true
    close()
    Qt.callLater(function() { popoutSwitchClosing = false })
  }

  readonly property string glyph: "󰊚"

  // Four dials stand two by two, or side by side on a screen too low for that.
  readonly property bool low: popup.availableCardHeight > 0 && popup.availableCardHeight < Style.space(400)
  readonly property int columns: names.length === 4 && !low ? 2 : names.length

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.glyph
    active: root.colorIcon && sampler.barLevel > 0
    activeColor: root.levelColors[Math.max(1, sampler.barLevel)]
    tooltipText: active ? root.statusText : strings.t("title")
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.RightButton) root.openDetails()
      else root.toggle()
    }
  }

  KeyboardPanel {
    id: popup
    anchorItem: button
    bar: root.bar
    owner: root
    open: root.popupOpen
    focusTarget: popup.loadedContent
    contentWidth: popup.fittedContentWidth(Style.space(columns > 3 ? 520 : 380))
    contentHeight: popup.fittedContentHeight(popup.loadedContentHeight)

    // The panel's window covers the screen, and passes clicks over the bar on to
    // the icon under them. The bar tells a third-party plugin only of its own
    // icons, though, so a click on any other would just close this panel. The
    // bar's strip is left out instead, and the bar takes its own clicks.
    mask: Region {
      readonly property bool upright: popup.barPos === "left" || popup.barPos === "right"
      x: popup.barPos === "left" ? popup.barThickness : 0
      y: popup.barPos === "top" ? popup.barThickness : 0
      width: popup.screenW - (upright ? popup.barThickness : 0)
      height: popup.screenH - (upright ? 0 : popup.barThickness)
    }

    content: PanelKeyCatcher {
      implicitHeight: column.implicitHeight
      anchors.fill: parent
      onCloseRequested: root.close()
      onTabRequested: function(direction) { if (root.bar) root.bar.switchPanelFrom(root, direction) }

      Column {
        id: column
        width: parent.width
        spacing: Style.space(14)

        PanelHero {
          width: parent.width
          title: strings.t("title")
          meta: root.statusText
          foreground: Commons.Color.popups.text

          iconComponent: Component {
            Text {
              textFormat: Text.PlainText
              text: root.glyph
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.display
            }
          }

          trailingControl: Component {
            HeroButton {
              glyph: "󰆍"
              tooltip: strings.t("action.details")
              onClicked: root.openDetails()
            }
          }
        }

        PanelSeparator { foreground: Commons.Color.popups.text }

        Grid {
          id: grid
          width: parent.width
          columns: root.columns
          topPadding: Style.space(4)
          bottomPadding: Style.space(4)
          rowSpacing: Style.space(14)
          readonly property real cell: width / columns

          Repeater {
            model: root.names

            Item {
              id: slot
              required property string modelData
              width: grid.cell
              height: dial.implicitHeight

              Dial {
                id: dial
                anchors.centerIn: parent
                diameter: Math.round(Math.min(Style.space(132), grid.cell - Style.space(10)))
                label: strings.t("name." + slot.modelData)
                detail: root.detailOf(slot.modelData)
                items: Load.drawn(sampler.groups[slot.modelData])
                colors: root.levelColors
              }
            }
          }
        }
      }
    }
  }

  ShellIpc {
    target: "io.github.rlimapro.omaload"

    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
  }
}
