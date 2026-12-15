import QtQuick

Rectangle {
    id: root

    property string text: ""
    property string variant: "default" // default | primary | ghost | danger
    property bool disabled: false
    property bool active: false

    signal clicked()

    implicitWidth: label.implicitWidth + 20
    implicitHeight: 30
    radius: Theme.radiusSm
    opacity: disabled ? 0.45 : 1.0

    color: {
        if (variant === "primary")
            return mouse.containsMouse && !disabled ? "#eba923" : Theme.amber
        if (variant === "danger")
            return mouse.containsMouse && !disabled ? "#d6453b" : Qt.rgba(Theme.alert.r, Theme.alert.g, Theme.alert.b, 0.22)
        if (variant === "ghost")
            return active ? Theme.panelAlt : (mouse.containsMouse && !disabled ? Theme.hover : "transparent")
        return active ? Theme.hover : (mouse.containsMouse && !disabled ? Theme.hover : Theme.panelAlt)
    }

    border.width: 1
    border.color: {
        if (variant === "primary") return Theme.amber
        if (variant === "danger") return Theme.alert
        if (active) return Theme.amber
        if (variant === "ghost") return mouse.containsMouse && !disabled ? Theme.lineStrong : Theme.line
        return mouse.containsMouse && !disabled ? Theme.lineStrong : Theme.line
    }

    Text {
        id: label
        anchors.centerIn: parent
        text: root.text
        color: {
            if (variant === "primary") return "#0b0e12"
            if (variant === "danger") return "#f29b94"
            return active ? Theme.amber : Theme.ink
        }
        font.family: Theme.fontUi
        font.pixelSize: 12
        font.weight: variant === "primary" ? Font.DemiBold : Font.Medium
    }

    MouseArea {
        id: mouse
        anchors.fill: parent
        hoverEnabled: true
        enabled: !root.disabled
        cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
        onClicked: root.clicked()
    }
}
