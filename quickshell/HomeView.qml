import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ScrollView {
    id: root

    property var desk: ({ manuals: [], changes: [], issues: [], trs: [] })
    property var library: null

    signal openManual(string manualId)
    signal openChange(string changeId)
    signal openIssue(string issueId)

    clip: true
    contentWidth: availableWidth

    function activeChanges() {
        const list = (desk && desk.changes) ? desk.changes : []
        return list.filter(c => c.status !== "launched" && c.status !== "withdrawn")
    }

    function activeTrs() {
        const list = (desk && desk.trs) ? desk.trs : []
        return list.filter(t => t.state === "launched")
    }

    ColumnLayout {
        width: root.availableWidth
        spacing: 20

        Item { height: 4 }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.leftMargin: 28
            Layout.rightMargin: 28
            spacing: 20

            // Header
            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4

                Text {
                    text: "DESK OVERVIEW"
                    color: Theme.amber
                    font.family: Theme.fontMono
                    font.pixelSize: 11
                    font.letterSpacing: 1.8
                }

                Text {
                    text: "Controlled Manual Desk"
                    color: Theme.ink
                    font.family: Theme.fontUi
                    font.pixelSize: 24
                    font.weight: Font.Bold
                }

                Text {
                    text: library && library.library_root
                        ? ("Library: " + library.library_root)
                        : "Native Quickshell prototype over the local Revdesk control API."
                    color: Theme.muted
                    font.family: Theme.fontMono
                    font.pixelSize: 11
                    elide: Text.ElideMiddle
                    Layout.fillWidth: true
                }
            }

            // KPI row
            RowLayout {
                Layout.fillWidth: true
                spacing: 12

                Repeater {
                    model: [
                        { label: "MANUALS", value: String((desk && desk.manuals) ? desk.manuals.length : 0), accent: Theme.ink },
                        { label: "OPEN CHANGES", value: String(root.activeChanges().length), accent: Theme.amber },
                        { label: "ISSUED REVISIONS", value: String((desk && desk.issues) ? desk.issues.length : 0), accent: Theme.ok },
                        { label: "ACTIVE TRs", value: String(root.activeTrs().length), accent: Theme.steel }
                    ]
                    delegate: Rectangle {
                        required property var modelData
                        Layout.fillWidth: true
                        Layout.preferredHeight: 74
                        radius: Theme.radiusMd
                        color: Theme.panel
                        border.width: 1
                        border.color: Theme.line

                        ColumnLayout {
                            anchors.fill: parent
                            anchors.margins: 14
                            spacing: 4

                            Text {
                                text: modelData.label
                                color: Theme.muted
                                font.family: Theme.fontMono
                                font.pixelSize: 10
                                font.letterSpacing: 1.4
                            }

                            Text {
                                text: modelData.value
                                color: modelData.accent
                                font.family: Theme.fontMono
                                font.pixelSize: 24
                                font.weight: Font.Bold
                            }
                        }
                    }
                }
            }

            // Manuals table
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: manualsCol.implicitHeight + 2
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    id: manualsCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    spacing: 0

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 34
                        color: Theme.panelAlt
                        radius: Theme.radiusMd

                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.left: parent.left
                            anchors.leftMargin: 14
                            text: "MANUALS IN LIBRARY"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.weight: Font.DemiBold
                            font.letterSpacing: 1.5
                        }
                    }

                    Repeater {
                        model: (desk && desk.manuals) ? desk.manuals : []
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            Layout.preferredHeight: 50
                            color: rowMouse.containsMouse ? Theme.hover : "transparent"

                            Rectangle {
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                height: 1
                                color: Theme.line
                            }

                            RowLayout {
                                anchors.fill: parent
                                anchors.leftMargin: 14
                                anchors.rightMargin: 14
                                spacing: 12

                                Text {
                                    Layout.preferredWidth: 84
                                    text: modelData.abbrev
                                    color: Theme.amber
                                    font.family: Theme.fontMono
                                    font.pixelSize: 12
                                    font.weight: Font.Bold
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: modelData.title
                                    color: Theme.ink
                                    font.family: Theme.fontUi
                                    font.pixelSize: 13
                                    elide: Text.ElideRight
                                }

                                StatusBadge {
                                    text: Theme.controlLabel(modelData.control_class)
                                    accent: Theme.steel
                                }

                                Text {
                                    Layout.preferredWidth: 110
                                    horizontalAlignment: Text.AlignRight
                                    text: modelData.current_issued || ("Next R" + modelData.next_revision)
                                    color: modelData.current_issued ? Theme.ok : Theme.muted
                                    font.family: Theme.fontMono
                                    font.pixelSize: 11
                                }
                            }

                            MouseArea {
                                id: rowMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.openManual(modelData.id)
                            }
                        }
                    }
                }
            }

            // Open changes table
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: changesCol.implicitHeight + 2
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    id: changesCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    spacing: 0

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 34
                        color: Theme.panelAlt
                        radius: Theme.radiusMd

                        Text {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.left: parent.left
                            anchors.leftMargin: 14
                            text: "OPEN CHANGE PACKAGES"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.weight: Font.DemiBold
                            font.letterSpacing: 1.5
                        }
                    }

                    Text {
                        visible: root.activeChanges().length === 0
                        text: "No open changes. Open any manual to start a change package."
                        color: Theme.muted
                        font.family: Theme.fontUi
                        font.pixelSize: 12
                        padding: 16
                    }

                    Repeater {
                        model: root.activeChanges()
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            Layout.preferredHeight: 50
                            color: chMouse.containsMouse ? Theme.hover : "transparent"

                            Rectangle {
                                anchors.left: parent.left
                                anchors.right: parent.right
                                anchors.top: parent.top
                                height: 1
                                color: Theme.line
                            }

                            RowLayout {
                                anchors.fill: parent
                                anchors.leftMargin: 14
                                anchors.rightMargin: 14
                                spacing: 12

                                Text {
                                    Layout.preferredWidth: 120
                                    text: modelData.id
                                    color: Theme.ink
                                    font.family: Theme.fontMono
                                    font.pixelSize: 12
                                    font.weight: Font.Bold
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: modelData.title
                                    color: Theme.ink
                                    font.family: Theme.fontUi
                                    font.pixelSize: 13
                                    elide: Text.ElideRight
                                }

                                Text {
                                    text: (modelData.kind || "wip").toUpperCase()
                                    color: Theme.muted
                                    font.family: Theme.fontMono
                                    font.pixelSize: 10
                                }

                                StatusBadge {
                                    text: modelData.status
                                    accent: Theme.statusColor(modelData.status)
                                }
                            }

                            MouseArea {
                                id: chMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.openChange(modelData.id)
                            }
                        }
                    }
                }
            }

            Item { height: 20 }
        }
    }
}
