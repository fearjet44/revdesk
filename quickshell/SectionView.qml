import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ScrollView {
    id: root

    property var backend
    property string manualId: ""
    property string sectionId: ""

    property var sectionData: null
    property var findings: []
    property bool loading: false
    property string localError: ""

    signal backToManual(string manualId)
    signal openChange(string changeId)

    clip: true
    contentWidth: availableWidth

    onManualIdChanged: load()
    onSectionIdChanged: load()

    function load() {
        if (!manualId || !sectionId || !backend || !backend.ready) return
        loading = true
        localError = ""
        backend.getIssuedSection(manualId, sectionId, data => {
            sectionData = data
            loading = false
        }, err => {
            localError = err
            loading = false
        })
        backend.getFindings(manualId, sectionId, list => {
            findings = list || []
        }, () => {
            findings = []
        })
    }

    ColumnLayout {
        width: root.availableWidth
        spacing: 0

        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: 28
            spacing: 16

            // Top bar
            RowLayout {
                Layout.fillWidth: true
                spacing: 10

                DeskButton {
                    text: "← Back to manual"
                    variant: "ghost"
                    onClicked: root.backToManual(root.manualId)
                }

                Item { Layout.fillWidth: true }

                StatusBadge {
                    visible: sectionData && sectionData.meta && sectionData.meta.managed
                    text: (sectionData && sectionData.meta) ? Theme.managedLabel(sectionData.meta.managed) : ""
                    accent: Theme.steel
                }

                StatusBadge {
                    visible: sectionData && sectionData.meta && sectionData.meta.rev_last_changed
                    text: (sectionData && sectionData.meta) ? ("Last changed: " + sectionData.meta.rev_last_changed) : ""
                    accent: Theme.ok
                }
            }

            // Error
            Text {
                visible: localError.length > 0
                text: localError
                color: "#f29b94"
                font.family: Theme.fontUi
                font.pixelSize: 13
            }

            // Managed notice
            Rectangle {
                visible: sectionData && sectionData.meta && sectionData.meta.managed
                Layout.fillWidth: true
                implicitHeight: managedMsg.implicitHeight + 16
                radius: Theme.radiusSm
                color: Qt.rgba(Theme.steel.r, Theme.steel.g, Theme.steel.b, 0.16)
                border.width: 1
                border.color: Theme.steel

                Text {
                    id: managedMsg
                    anchors.fill: parent
                    anchors.margins: 8
                    text: "Managed page — generated automatically by Revdesk from the manual and page ledger. Authors do not hand-edit this page."
                    color: Theme.ink
                    font.family: Theme.fontUi
                    font.pixelSize: 12
                    wrapMode: Text.WordWrap
                }
            }

            // Page ledger stamps strip
            Flow {
                visible: sectionData && sectionData.pages && sectionData.pages.length > 0
                Layout.fillWidth: true
                spacing: 6

                Repeater {
                    model: (sectionData && sectionData.pages) ? sectionData.pages : []
                    delegate: StatusBadge {
                        required property var modelData
                        text: modelData.slot + " · " + modelData.rev + (modelData.dagger ? " †" : "")
                        accent: modelData.dagger ? Theme.amber : Theme.steel
                    }
                }
            }

            // Paper sheet
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: paperCol.implicitHeight + 56
                radius: Theme.radiusMd
                color: Theme.paper
                border.width: 1
                border.color: Theme.paperRule

                ColumnLayout {
                    id: paperCol
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.top: parent.top
                    anchors.margins: 28
                    spacing: 14

                    RowLayout {
                        Layout.fillWidth: true

                        Text {
                            text: (sectionData && sectionData.manual) ? sectionData.manual.title.toUpperCase() : ""
                            color: Theme.paperMuted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.letterSpacing: 1.2
                        }

                        Item { Layout.fillWidth: true }

                        Text {
                            text: (sectionData && sectionData.meta) ? sectionData.meta.id : root.sectionId
                            color: Theme.stamp
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.weight: Font.Bold
                        }
                    }

                    Rectangle {
                        Layout.fillWidth: true
                        height: 1
                        color: Theme.paperRule
                    }

                    Text {
                        Layout.fillWidth: true
                        text: (sectionData && sectionData.meta) ? sectionData.meta.title : (loading ? "Loading section…" : "")
                        color: Theme.paperInk
                        font.family: Theme.fontUi
                        font.pixelSize: 20
                        font.weight: Font.Bold
                        wrapMode: Text.WordWrap
                    }

                    TextEdit {
                        Layout.fillWidth: true
                        readOnly: true
                        selectByMouse: true
                        wrapMode: TextEdit.WordWrap
                        text: sectionData ? (sectionData.body || "(Empty section)") : ""
                        color: Theme.paperInk
                        selectionColor: Theme.amber
                        font.family: Theme.fontUi
                        font.pixelSize: 13
                    }
                }
            }

            // Crew findings block
            Rectangle {
                visible: findings.length > 0
                Layout.fillWidth: true
                implicitHeight: findCol.implicitHeight + 24
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    id: findCol
                    anchors.fill: parent
                    anchors.margins: 12
                    spacing: 8

                    Text {
                        text: "CREW FINDINGS (" + findings.length + ")"
                        color: Theme.amber
                        font.family: Theme.fontMono
                        font.pixelSize: 10
                        font.weight: Font.Bold
                        font.letterSpacing: 1.5
                    }

                    Repeater {
                        model: root.findings
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            implicitHeight: fRow.implicitHeight + 14
                            radius: Theme.radiusSm
                            color: Theme.panelAlt
                            border.width: 1
                            border.color: Theme.line

                            ColumnLayout {
                                id: fRow
                                anchors.fill: parent
                                anchors.margins: 7
                                spacing: 4

                                RowLayout {
                                    Layout.fillWidth: true
                                    Text {
                                        text: modelData.author + " · " + modelData.issue + " · " + modelData.at
                                        color: Theme.muted
                                        font.family: Theme.fontMono
                                        font.pixelSize: 10
                                    }
                                    Item { Layout.fillWidth: true }
                                    StatusBadge {
                                        text: modelData.status
                                        accent: modelData.status === "open" ? Theme.amber : Theme.ok
                                    }
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: modelData.body
                                    color: Theme.ink
                                    font.family: Theme.fontUi
                                    font.pixelSize: 12
                                    wrapMode: Text.WordWrap
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
