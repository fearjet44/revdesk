import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

ScrollView {
    id: root

    property var backend
    property string manualId: ""

    property var manual: null
    property var launched: null
    property bool loading: false
    property string localError: ""

    // Inline Start Change composer state
    property bool composerOpen: false
    property string draftTitle: ""
    property string draftReason: ""
    property string draftKind: "tr"
    property string draftSectionId: ""
    property bool creating: false

    signal openSection(string manualId, string sectionId)
    signal openChange(string changeId)
    signal openIssue(string issueId)

    clip: true
    contentWidth: availableWidth

    onManualIdChanged: load()

    function load() {
        if (!manualId || !backend || !backend.ready) return
        loading = true
        localError = ""
        composerOpen = false
        backend.getManual(manualId, data => {
            manual = data
            loading = false
            // Pick first editable (non-managed) section as default for new change
            draftSectionId = ""
            if (data && data.sections) {
                for (let i = 0; i < data.sections.length; i++) {
                    if (!data.sections[i].managed) {
                        draftSectionId = data.sections[i].id
                        break
                    }
                }
            }
        }, err => {
            localError = err
            loading = false
        })
        backend.getLaunched(manualId, data => {
            launched = data
        }, () => {
            launched = null
        })
    }

    function editableSections() {
        if (!manual || !manual.sections) return []
        return manual.sections.filter(s => !s.managed)
    }

    function submitNewChange() {
        if (!manual || !draftTitle.trim() || !draftSectionId) {
            localError = "Enter a title and choose an author section."
            return
        }
        creating = true
        localError = ""
        const payload = {
            manual: manual.id,
            title: draftTitle.trim(),
            reason: draftReason.trim() || "Manual correction",
            kind: draftKind,
            sectionIds: [draftSectionId]
        }
        if (manual.current_issued) payload.supersedes = manual.current_issued
        backend.startChange(payload, created => {
            creating = false
            composerOpen = false
            draftTitle = ""
            draftReason = ""
            root.openChange(created.id)
        }, err => {
            creating = false
            localError = err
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
                            text: manual ? manual.abbrev : root.manualId.toUpperCase()
                            color: Theme.amber
                            font.family: Theme.fontMono
                            font.pixelSize: 12
                            font.weight: Font.Bold
                        }

                        StatusBadge {
                            visible: manual !== null
                            text: manual ? Theme.controlLabel(manual.control_class) : ""
                            accent: Theme.steel
                        }

                        StatusBadge {
                            visible: manual && manual.pagination && manual.pagination.control_surface
                            text: (manual && manual.pagination) ? manual.pagination.control_surface.toUpperCase() : ""
                            accent: Theme.note
                        }

                        StatusBadge {
                            visible: launched !== null && launched.tag_ok === false
                            text: "LAUNCH INTEGRITY MISMATCH"
                            accent: Theme.alert
                        }
                    }

                    Text {
                        text: manual ? manual.title : (loading ? "Loading manual…" : "Manual")
                        color: Theme.ink
                        font.family: Theme.fontUi
                        font.pixelSize: 22
                        font.weight: Font.Bold
                        wrapMode: Text.WordWrap
                        Layout.fillWidth: true
                    }

                    Text {
                        visible: manual !== null
                        text: manual
                            ? ("Owner: " + manual.owner + "  ·  Authority: " + manual.authority +
                               (manual.effective ? ("  ·  Effective: " + manual.effective) : ""))
                            : ""
                        color: Theme.muted
                        font.family: Theme.fontMono
                        font.pixelSize: 11
                    }
                }

                DeskButton {
                    visible: manual && manual.current_issued
                    text: "Issued " + (manual ? manual.current_issued : "")
                    variant: "ghost"
                    onClicked: root.openIssue(manual.current_issued)
                }

                DeskButton {
                    visible: manual !== null
                    text: "Reference PDF"
                    variant: "ghost"
                    onClicked: backend.openManualPdf(manual.id, "reference")
                }

                DeskButton {
                    visible: manual !== null
                    text: composerOpen ? "Cancel" : "Start change"
                    variant: composerOpen ? "ghost" : "primary"
                    onClicked: composerOpen = !composerOpen
                }
            }

            // Local error
            Rectangle {
                visible: localError.length > 0
                Layout.fillWidth: true
                implicitHeight: errTxt.implicitHeight + 16
                radius: Theme.radiusSm
                color: Qt.rgba(Theme.alert.r, Theme.alert.g, Theme.alert.b, 0.16)
                border.width: 1
                border.color: Theme.alert

                Text {
                    id: errTxt
                    anchors.fill: parent
                    anchors.margins: 8
                    text: localError
                    color: "#f29b94"
                    font.family: Theme.fontUi
                    font.pixelSize: 12
                    wrapMode: Text.WordWrap
                }
            }

            // Inline Start Change composer
            Rectangle {
                visible: composerOpen && manual !== null
                Layout.fillWidth: true
                implicitHeight: formCol.implicitHeight + 28
                radius: Theme.radiusMd
                color: Theme.panelAlt
                border.width: 1
                border.color: Theme.amber

                ColumnLayout {
                    id: formCol
                    anchors.fill: parent
                    anchors.margins: 14
                    spacing: 10

                    Text {
                        text: "START A CHANGE PACKAGE"
                        color: Theme.amber
                        font.family: Theme.fontMono
                        font.pixelSize: 11
                        font.weight: Font.Bold
                        font.letterSpacing: 1.4
                    }

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10

                        DeskButton {
                            text: "Temporary Revision (TR)"
                            active: root.draftKind === "tr"
                            onClicked: root.draftKind = "tr"
                        }

                        DeskButton {
                            text: "Full Revision"
                            active: root.draftKind === "rev"
                            onClicked: root.draftKind = "rev"
                        }

                        Item { Layout.fillWidth: true }
                    }

                    // Title input
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 34
                        radius: Theme.radiusSm
                        color: Theme.panel
                        border.width: 1
                        border.color: titleField.activeFocus ? Theme.amber : Theme.line

                        TextInput {
                            id: titleField
                            anchors.fill: parent
                            anchors.leftMargin: 10
                            anchors.rightMargin: 10
                            verticalAlignment: TextInput.AlignVCenter
                            color: Theme.ink
                            font.family: Theme.fontUi
                            font.pixelSize: 12
                            text: root.draftTitle
                            onTextChanged: root.draftTitle = text

                            Text {
                                anchors.fill: parent
                                verticalAlignment: Text.AlignVCenter
                                text: "Change title (e.g. Clarify flight locating procedure)"
                                color: Theme.faint
                                font: titleField.font
                                visible: titleField.text.length === 0
                            }
                        }
                    }

                    // Reason input
                    Rectangle {
                        Layout.fillWidth: true
                        Layout.preferredHeight: 34
                        radius: Theme.radiusSm
                        color: Theme.panel
                        border.width: 1
                        border.color: reasonField.activeFocus ? Theme.amber : Theme.line

                        TextInput {
                            id: reasonField
                            anchors.fill: parent
                            anchors.leftMargin: 10
                            anchors.rightMargin: 10
                            verticalAlignment: TextInput.AlignVCenter
                            color: Theme.ink
                            font.family: Theme.fontUi
                            font.pixelSize: 12
                            text: root.draftReason
                            onTextChanged: root.draftReason = text

                            Text {
                                anchors.fill: parent
                                verticalAlignment: Text.AlignVCenter
                                text: "Reason for change (audit log)"
                                color: Theme.faint
                                font: reasonField.font
                                visible: reasonField.text.length === 0
                            }
                        }
                    }

                    // Section selector
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: 10

                        Text {
                            text: "Section:"
                            color: Theme.muted
                            font.family: Theme.fontUi
                            font.pixelSize: 12
                        }

                        ComboBox {
                            id: sectionPicker
                            Layout.fillWidth: true
                            model: root.editableSections()
                            textRole: "title"
                            onActivated: idx => {
                                const list = root.editableSections()
                                if (list[idx]) root.draftSectionId = list[idx].id
                            }
                        }

                        DeskButton {
                            text: creating ? "Creating…" : "Create package"
                            variant: "primary"
                            disabled: creating || root.draftTitle.trim().length === 0 || root.draftSectionId.length === 0
                            onClicked: root.submitNewChange()
                        }
                    }
                }
            }

            // Active TRs strip
            Rectangle {
                visible: launched && launched.active_trs && launched.active_trs.length > 0
                Layout.fillWidth: true
                Layout.preferredHeight: 40
                radius: Theme.radiusSm
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 14
                    anchors.rightMargin: 14
                    spacing: 10

                    Text {
                        text: "ACTIVE TEMPORARY REVISIONS:"
                        color: Theme.muted
                        font.family: Theme.fontMono
                        font.pixelSize: 10
                    }

                    Text {
                        text: (launched && launched.active_trs) ? launched.active_trs.join(", ") : ""
                        color: Theme.amber
                        font.family: Theme.fontMono
                        font.pixelSize: 11
                        font.weight: Font.Bold
                    }

                    Item { Layout.fillWidth: true }
                }
            }

            // Sections list
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: secCol.implicitHeight + 2
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    id: secCol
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
                            text: "SECTIONS (" + ((manual && manual.sections) ? manual.sections.length : 0) + ")"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                            font.weight: Font.DemiBold
                            font.letterSpacing: 1.5
                        }
                    }

                    Repeater {
                        model: (manual && manual.sections) ? manual.sections : []
                        delegate: Rectangle {
                            required property var modelData
                            Layout.fillWidth: true
                            Layout.preferredHeight: 46
                            color: secMouse.containsMouse ? Theme.hover : "transparent"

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
                                    elide: Text.ElideRight
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: modelData.title
                                    color: modelData.managed ? Theme.muted : Theme.ink
                                    font.family: Theme.fontUi
                                    font.pixelSize: 13
                                    elide: Text.ElideRight
                                }

                                StatusBadge {
                                    visible: Boolean(modelData.managed)
                                    text: Theme.managedLabel(modelData.managed)
                                    accent: Theme.steel
                                }

                                StatusBadge {
                                    visible: Boolean(modelData.open_change)
                                    text: modelData.open_change || ""
                                    accent: Theme.amber
                                }

                                Text {
                                    Layout.preferredWidth: 70
                                    horizontalAlignment: Text.AlignRight
                                    text: modelData.rev_last_changed || "—"
                                    color: Theme.faint
                                    font.family: Theme.fontMono
                                    font.pixelSize: 11
                                }
                            }

                            MouseArea {
                                id: secMouse
                                anchors.fill: parent
                                hoverEnabled: true
                                cursorShape: Qt.PointingHandCursor
                                onClicked: {
                                    if (modelData.open_change) {
                                        root.openChange(modelData.open_change)
                                    } else {
                                        root.openSection(manual.id, modelData.id)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
