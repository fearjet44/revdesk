import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ScrollView {
    id: root

    property var backend

    clip: true
    contentWidth: availableWidth

    ColumnLayout {
        width: root.availableWidth
        spacing: 0

        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: 28
            spacing: 18

            RowLayout {
                Layout.fillWidth: true

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 4

                    Text {
                        text: "DESK SETUP"
                        color: Theme.amber
                        font.family: Theme.fontMono
                        font.pixelSize: 11
                        font.letterSpacing: 1.8
                    }

                    Text {
                        text: "Prerequisites"
                        color: Theme.ink
                        font.family: Theme.fontUi
                        font.pixelSize: 24
                        font.weight: Font.Bold
                    }

                    Text {
                        text: "Revdesk uses local tools on this machine to make PDFs and maintain the library."
                        color: Theme.muted
                        font.family: Theme.fontUi
                        font.pixelSize: 13
                    }
                }

                DeskButton {
                    text: backend && backend.busy ? "Checking…" : "Check again"
                    variant: "primary"
                    disabled: !backend || !backend.ready || backend.busy
                    onClicked: backend.refreshAll()
                }
            }

            Rectangle {
                visible: backend && backend.doctor && backend.doctor.ok
                Layout.fillWidth: true
                Layout.preferredHeight: 38
                radius: Theme.radiusSm
                color: Qt.rgba(Theme.ok.r, Theme.ok.g, Theme.ok.b, 0.16)
                border.width: 1
                border.color: Theme.ok

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: 12
                    text: "All tools found."
                    color: Theme.ink
                    font.family: Theme.fontUi
                    font.pixelSize: 12
                    font.weight: Font.DemiBold
                }
            }

            Rectangle {
                Layout.fillWidth: true
                implicitHeight: toolCol.implicitHeight + 2
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    id: toolCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    spacing: 0

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 34
                        color: Theme.panelAlt
                        radius: Theme.radiusMd

                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 14
                            anchors.rightMargin: 14
                            spacing: 12

                            Text { Layout.preferredWidth: 100; text: "TOOL"; color: Theme.muted; font.family: Theme.fontMono; font.pixelSize: 10 }
                            Text { Layout.preferredWidth: 180; text: "NEEDED FOR"; color: Theme.muted; font.family: Theme.fontMono; font.pixelSize: 10 }
                            Text { Layout.fillWidth: true; text: "FOUND"; color: Theme.muted; font.family: Theme.fontMono; font.pixelSize: 10 }
                            Text { Layout.preferredWidth: 140; text: "VERSION"; color: Theme.muted; font.family: Theme.fontMono; font.pixelSize: 10 }
                            Text { Layout.preferredWidth: 80; text: "STATUS"; color: Theme.muted; font.family: Theme.fontMono; font.pixelSize: 10 }
                        }
                    }

                    Repeater {
                        model: (backend && backend.doctor && backend.doctor.tools) ? backend.doctor.tools : []
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: Math.max(46, rowContent.implicitHeight + 14)
                            color: "transparent"

                            Rectangle {
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                height: 1
                                color: Theme.line
                            }

                            RowLayout {
                                id: rowContent
                                anchors.fill: parent
                                anchors.leftMargin: 14
                                anchors.rightMargin: 14
                                spacing: 12

                                Text {
                                    Layout.preferredWidth: 100
                                    text: modelData.name
                                    color: Theme.ink
                                    font.family: Theme.fontMono
                                    font.pixelSize: 12
                                    font.weight: Font.Bold
                                }

                                Text {
                                    Layout.preferredWidth: 180
                                    text: modelData.needed_for
                                    color: Theme.muted
                                    font.family: Theme.fontUi
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                }

                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 2

                                    Text {
                                        Layout.fillWidth: true
                                        text: modelData.path || "Not found"
                                        color: modelData.path ? Theme.ink : "#f29b94"
                                        font.family: Theme.fontMono
                                        font.pixelSize: 11
                                        elide: Text.ElideMiddle
                                    }

                                    Text {
                                        visible: !modelData.path && Boolean(modelData.override)
                                        Layout.fillWidth: true
                                        text: modelData.override
                                            ? (modelData.override.env + " points at missing path " + modelData.override.path)
                                            : ""
                                        color: Theme.amber
                                        font.family: Theme.fontMono
                                        font.pixelSize: 10
                                        wrapMode: Text.WordWrap
                                    }

                                    Text {
                                        visible: !modelData.path && !modelData.override && Boolean(modelData.install)
                                        Layout.fillWidth: true
                                        text: modelData.install || ""
                                        color: Theme.muted
                                        font.family: Theme.fontMono
                                        font.pixelSize: 10
                                        elide: Text.ElideRight
                                    }
                                }

                                Text {
                                    Layout.preferredWidth: 140
                                    text: modelData.version || "—"
                                    color: Theme.muted
                                    font.family: Theme.fontMono
                                    font.pixelSize: 11
                                    elide: Text.ElideRight
                                }

                                StatusBadge {
                                    text: modelData.path ? "OK" : "MISSING"
                                    accent: modelData.path ? Theme.ok : Theme.alert
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
