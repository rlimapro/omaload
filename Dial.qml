import QtQuick
import QtQuick.Shapes
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Load.js" as Load

// One gauge: an open 270° arc like the speed test's, with a thin ring around it
// showing where heavy use starts on this machine. Two or three pieces of the
// same hardware are arcs inside one another; the figure is the worst one's, and
// its arc the bright one. Each arc takes the color of the level it's in.
Item {
  id: dial

  required property string label
  property string detail: ""
  // { id, reading: { use, level }, limits } for each arc, outermost first.
  property var items: []
  // Calm, busy, maxed.
  property var colors: [foreground, foreground, foreground]
  property color foreground: Commons.Color.popups.text
  property real diameter: Style.space(132)

  readonly property var lead: Load.lead(items)
  readonly property real use: lead ? lead.reading.use : -1
  readonly property int level: lead ? lead.reading.level : 0
  // Numbers, so that a new sample with the same limits redraws nothing.
  readonly property real busyAt: lead ? lead.limits.busy : 0.8
  readonly property real maxedAt: lead ? lead.limits.maxed : 0.95
  readonly property int arcs: Math.max(1, items.length)

  // 0° = 3 o'clock, increasing clockwise (PathAngleArc's convention).
  readonly property real dialStart: 135
  readonly property real dialSweep: 270
  readonly property real ringWidth: Math.max(2, Style.space(2))
  readonly property real arcGap: Style.space(2)
  readonly property real arcWidth: Style.space(arcs === 1 ? 9 : arcs === 2 ? 7 : 5)
  readonly property real ringRadius: diameter / 2 - ringWidth / 2
  readonly property real arcRadius: diameter / 2 - ringWidth - Style.space(3) - arcWidth / 2
  function radiusOf(index) { return arcRadius - index * (arcWidth + arcGap) }
  readonly property real hollow: (radiusOf(arcs - 1) - arcWidth / 2) * 2
  readonly property bool known: use >= 0
  readonly property color levelColor: colors[level]

  implicitWidth: diameter
  implicitHeight: diameter
  opacity: known ? 1 : 0.5
  Behavior on opacity { NumberAnimation { duration: Style.duration(240); easing.type: Easing.OutCubic } }

  property color levelShade: levelColor
  Behavior on levelShade { ColorAnimation { duration: Style.duration(240) } }

  component Arc: ShapePath {
    id: arc
    property real from: 0
    property real to: 1
    property real radius: dial.arcRadius
    fillColor: "transparent"
    capStyle: ShapePath.FlatCap
    PathAngleArc {
      centerX: dial.width / 2
      centerY: dial.height / 2
      radiusX: arc.radius
      radiusY: arc.radius
      startAngle: dial.dialStart + dial.dialSweep * arc.from
      sweepAngle: dial.dialSweep * Math.max(0, arc.to - arc.from)
    }
  }

  Shape {
    anchors.fill: parent
    preferredRendererType: Shape.CurveRenderer

    // The ring: calm, heavy, maxed.
    Arc {
      to: dial.busyAt
      radius: dial.ringRadius
      strokeWidth: dial.ringWidth
      strokeColor: Util.alpha(dial.foreground, 0.16)
    }
    Arc {
      from: dial.busyAt
      to: dial.maxedAt
      radius: dial.ringRadius
      strokeWidth: dial.ringWidth
      strokeColor: dial.colors[1]
    }
    Arc {
      from: dial.maxedAt
      radius: dial.ringRadius
      strokeWidth: dial.ringWidth
      strokeColor: dial.colors[2]
    }
  }

  Repeater {
    // A count, so that a new sample moves the arcs rather than remaking them.
    model: dial.arcs

    Item {
      id: slot
      required property int index
      readonly property var item: dial.items[index] || null
      readonly property bool leading: dial.arcs === 1 || (!!item && !!dial.lead && item.id === dial.lead.id)
      readonly property int level: item ? item.reading.level : 0
      anchors.fill: parent

      // Figures land once a second; glide between them rather than snap. In
      // whole percents, as written: a hair's difference isn't worth drawing.
      readonly property real percent: item ? Load.percent(item.reading.use) : 0
      property real shown: percent / 100
      Behavior on shown { NumberAnimation { duration: Style.duration(600); easing.type: Easing.OutCubic } }
      property color shade: Util.alpha(dial.colors[level], leading || level > 0 ? 1 : 0.5)
      Behavior on shade { ColorAnimation { duration: Style.duration(240) } }

      // The full scale; the figure is drawn over it, apart, as only it moves.
      Shape {
        anchors.fill: parent
        preferredRendererType: Shape.CurveRenderer
        Arc {
          radius: dial.radiusOf(slot.index)
          strokeWidth: dial.arcWidth
          strokeColor: Util.alpha(dial.foreground, 0.1)
        }
      }

      Shape {
        anchors.fill: parent
        preferredRendererType: Shape.CurveRenderer
        Arc {
          to: slot.shown
          radius: dial.radiusOf(slot.index)
          strokeWidth: dial.arcWidth
          strokeColor: slot.shown > 0.002 ? slot.shade : "transparent"
        }
      }
    }
  }

  Text {
    anchors.centerIn: parent
    textFormat: Text.PlainText
    width: dial.hollow * 0.86
    horizontalAlignment: Text.AlignHCenter
    fontSizeMode: Text.HorizontalFit
    minimumPixelSize: Style.font.caption
    text: dial.known ? Commons.I18n.formatNumber(Load.percent(dial.use)) + "%" : "–"
    color: dial.level > 0 ? dial.levelShade : dial.foreground
    font.family: Style.font.family
    font.pixelSize: Style.font.display
    font.bold: true
  }

  // The gap at the foot of the scale names it.
  Text {
    anchors.horizontalCenter: parent.horizontalCenter
    anchors.bottom: parent.bottom
    anchors.bottomMargin: Style.space(8)
    textFormat: Text.PlainText
    text: dial.label.toUpperCase()
    color: Qt.darker(dial.foreground, 1.4)
    font.family: Style.font.family
    font.pixelSize: Style.font.caption
    font.bold: true
    font.letterSpacing: 1.2
  }

  HoverHandler { id: hover }
  PanelToolTip {
    visible: hover.hovered && dial.detail !== ""
    text: dial.detail
    // Off the edge of the screen.
    margins: Style.space(4)
  }
}
