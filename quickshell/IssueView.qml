import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ScrollView {
    id: root

    property var backend
    property string issueId: ""

    property var issue: null
    property bool loading: false
    property string localError: ""

    signal openSection(string manualId, string sectionId)
    signal openManual(string manualId)

    clip: true
    contentWidth: availableWidth

    onIssueIdChanged: load()

    function load() {
        if (!issueId || !backend || !backend.ready) return
        loading = true
        localError = ""
        backend.getIssue(issueId, data => {
            issue = data
            loading = false
        }, err => {
            localError = err
            loading = false
        })
    }

    ColumnLayout {
        width: root.availableWidth
        spacing: 0

        ColumnLayout {
            Layout.fillWidth: true
            Layout.margins: 28
            spacing: 18

            // Header
            RowLayout {
                Layout.fillWidth: true
                spacing: 12

                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 4

                    RowLayout {
                        spacing: 8

                        Text {
                            text: "ISSUED REVISION"
                            color: Theme.ok
                            font.family: Theme.fontMono
                            font.pixelSize: 11
                            font.letterSpacing: 1.6
                        }

                        StatusBadge {
                            visible: issue !== null
                            text: issue ? Theme.controlLabel(issue.control_class) : ""
                            accent: Theme.steel
                        }
                    }

                    Text {
                        text: issue ? issue.id : root.issueId
                        color: Theme.ink
                        font.family: Theme.fontMono
                        font.pixelSize: 24
                        font.weight: Font.Bold
                    }

                    Text {
                        visible: issue !== null
                        text: issue
                            ? ("Effective " + issue.effective + "  ·  Launched " + issue.launched_at +
                               (issue.supersedes ? ("  ·  Supersedes " + issue.supersedes) : ""))
                            : ""
                        color: Theme.muted
                        font.family: Theme.fontMono
                        font.pixelSize: 11
                    }
                }

                DeskButton {
                    visible: issue !== null
                    text: "Open manual"
                    variant: "ghost"
                    onClicked: root.openManual(issue.manual)
                }

                DeskButton {
                    visible: issue !== null
                    text: "Reference PDF"
                    variant: "primary"
                    onClicked: backend.openIssuePdf(issue.id, "reference")
                }

                DeskButton {
                    visible: issue !== null
                    text: "Regulator PDF"
                    variant: "ghost"
                    onClicked: backend.openIssuePdf(issue.id, "regulator")
                }
            }

            Text {
                visible: localError.length > 0
                text: localError
                color: "#f29b94"
                font.family: Theme.fontUi
                font.pixelSize: 13
            }

            // Instrument & Artifact cards
            RowLayout {
                visible: issue !== null
                Layout.fillWidth: true
                spacing: 12

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: instCol.implicitHeight + 24
                    radius: Theme.radiusMd
                    color: Theme.panel
                    border.width: 1
                    border.color: Theme.line

                    ColumnLayout {
                        id: instCol
                        anchors.fill: parent
                        anchors.margins: 12
                        spacing: 6

                        Text {
                            text: "APPROVING INSTRUMENT"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.letterSpacing: 1.4
                        }

                        Text {
                            text: (issue && issue.instrument)
                                ? (issue.instrument.type + " · " + issue.instrument.authority + " (" + issue.instrument.dated + ")")
                                : "—"
                            color: Theme.ink
                            font.family: Theme.fontUi
                            font.pixelSize: 13
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }

                        Text {
                            text: (issue && issue.instrument && issue.instrument.file)
                                ? ("File: " + issue.instrument.file)
                                : "Not on file (baseline import)"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 11
                            elide: Text.ElideMiddle
                            Layout.fillWidth: true
                        }

                        Text {
                            visible: Boolean(issue && issue.instrument && issue.instrument.sha256)
                            text: (issue && issue.instrument) ? ("SHA-256: " + issue.instrument.sha256) : ""
                            color: Theme.faint
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            elide: Text.ElideMiddle
                            Layout.fillWidth: true
                        }
                    }
                }

                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: artCol.implicitHeight + 24
                    radius: Theme.radiusMd
                    color: Theme.panel
                    border.width: 1
                    border.color: Theme.line

                    ColumnLayout {
                        id: artCol
                        anchors.fill: parent
                        anchors.margins: 12
                        spacing: 6

                        Text {
                            text: "LAUNCH RECORD"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.letterSpacing: 1.4
                        }

                        Text {
                            text: (issue && issue.summary) ? issue.summary : "—"
                            color: Theme.ink
                            font.family: Theme.fontUi
                            font.pixelSize: 13
                            wrapMode: Text.WordWrap
                            Layout.fillWidth: true
                        }

                        Text {
                            text: (issue && issue.incorporated_trs && issue.incorporated_trs.length > 0)
                                ? ("Incorporated TRs: " + issue.incorporated_trs.join(", "))
                                : "Incorporated TRs: none"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 11
                        }

                        Text {
                            visible: Boolean(issue && issue.manual_artifact && issue.manual_artifact.sha256)
                            text: (issue && issue.manual_artifact) ? ("Artifact SHA-256: " + issue.manual_artifact.sha256) : ""
                            color: Theme.faint
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            elide: Text.ElideMiddle
                            Layout.fillWidth: true
                        }
                    }
                }
            }

            // Issued sections
            Rectangle {
                visible: issue !== null
                Layout.fillWidth: true
                implicitHeight: issSecCol.implicitHeight + 2
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    id: issSecCol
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
                            text: "SECTIONS IN THIS REVISION (" + ((issue && issue.sections) ? issue.sections.length : 0) + ")"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.weight: Font.DemiBold
                            font.letterSpacing: 1.5
                        }
                    }

                    Repeater {
                        model: (issue && issue.sections) ? issue.sections : []
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            Layout.preferredHeight: 42
                            color: isMouse.containsMouse ? Theme.hover : "transparent"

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
                                spacing: 10

                                Text {
                                    Layout.preferredWidth: 110
                                    text: modelData.id
                                    color: Theme.muted
                                    font.family: Theme.fontMono
                                    font.pixelSize: 11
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
                                    text: modelData.rev_last_changed || "—"
                                    color: Theme.faint
                                    font.family: Theme.fontMono
                                    font.pixelSize: 11
                                }
                            }

                            MouseArea {
                                id: isMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.openSection(issue.manual, modelData.id)
                            }
                        }
                    }
                }
            }
        }
    }
}
