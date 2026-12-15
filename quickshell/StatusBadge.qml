import QtQuick

Rectangle {
    id: root

    property string text: ""
    property color accent: Theme.steel

    implicitWidth: label.implicitWidth + 14
    implicitHeight: 20
    radius: Theme.radiusSm
    color: Qt.rgba(accent.r, accent.g, accent.b, 0.16)
    border.width: 1
    border.color: Qt.rgba(accent.r, accent.g, accent.b, 0.55)

    Text {
        id: label
        anchors.centerIn: parent
        text: root.text
        color: root.accent
        font.family: Theme.fontMono
        font.pixelSize: 10
        font.weight: Font.DemiBold
    }
}
