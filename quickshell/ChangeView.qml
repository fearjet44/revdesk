import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

Item {
    id: root

    property var backend
    property string changeId: ""

    property var change: null
    property string activeSectionId: ""
    property string activeTab: "edit" // edit | review

    // Editor state
    property string originalBody: ""
    property string editedBody: ""
    property bool dirty: editedBody !== originalBody
    property bool saving: false
    property string saveNotice: ""
    property string localError: ""

    // Review state
    property var reviewData: null
    property string newCommentBody: ""
    property int newCommentLine: 1

    signal openManual(string manualId)

    onChangeIdChanged: loadChange()

    function loadChange() {
        if (!changeId || !backend || !backend.ready) return
        localError = ""
        saveNotice = ""
        backend.getChange(changeId, data => {
            change = data
            if (data && data.touched && data.touched.length > 0) {
                let keep = false
                for (let i = 0; i < data.touched.length; i++) {
                    if (data.touched[i].id === activeSectionId) keep = true
                }
                if (!keep) activeSectionId = data.touched[0].id
                loadActiveSection()
            } else {
                activeSectionId = ""
            }
        }, err => {
            localError = err
        })
    }

    function loadActiveSection() {
        if (!change || !activeSectionId) return
        localError = ""
        saveNotice = ""
        if (activeTab === "edit") {
            backend.getWorkingSection(change.id, activeSectionId, sec => {
                originalBody = sec ? (sec.body || "") : ""
                editedBody = originalBody
            }, err => {
                localError = err
            })
        } else {
            backend.getReviewSection(change.id, activeSectionId, rev => {
                reviewData = rev
            }, err => {
                localError = err
            })
        }
    }

    function saveSection() {
        if (!change || !activeSectionId || saving) return
        saving = true
        localError = ""
        saveNotice = ""
        backend.saveWorkingSection(change.id, activeSectionId, editedBody, sec => {
            saving = false
            originalBody = sec ? (sec.body || editedBody) : editedBody
            editedBody = originalBody
            saveNotice = "Saved working copy."
        }, err => {
            saving = false
            localError = err
        })
    }

    function runTransition(action) {
        if (!change) return
        localError = ""
        backend.transitionChange(change.id, action, updated => {
            change = updated
        }, err => {
            localError = err
        })
    }

    function runReturnToEdit() {
        if (!change) return
        localError = ""
        backend.returnToEdit(change.id, updated => {
            change = updated
        }, err => {
            localError = err
        })
    }

    function postReviewQuery() {
        if (!change || !activeSectionId || !newCommentBody.trim()) return
        localError = ""
        backend.addComment(change.id, {
            section: activeSectionId,
            line: Math.max(1, newCommentLine),
            side: "new",
            body: newCommentBody.trim()
        }, () => {
            newCommentBody = ""
            loadActiveSection()
        }, err => {
            localError = err
        })
    }

    Shortcut {
        sequence: "Ctrl+S"
        enabled: root.visible && root.activeTab === "edit" && root.dirty
        onActivated: root.saveSection()
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 24
        spacing: 14

        // Header
        RowLayout {
            Layout.fillWidth: true
            spacing: 10

            ColumnLayout {
                Layout.fillWidth: true
                spacing: 4

                RowLayout {
                    spacing: 8

                    Text {
                        text: change ? change.id : root.changeId
                        color: Theme.amber
                        font.family: Theme.fontMono
                        font.pixelSize: 12
                        font.weight: Font.Bold
                    }

                    StatusBadge {
                        visible: change !== null
                        text: change ? change.status : ""
                        accent: change ? Theme.statusColor(change.status) : Theme.steel
                    }

                    StatusBadge {
                        visible: change !== null
                        text: change ? (change.kind || "wip").toUpperCase() : ""
                        accent: Theme.steel
                    }

                    StatusBadge {
                        visible: change && change.instrument
                        text: "INSTRUMENT ATTACHED"
                        accent: Theme.ok
                    }
                }

                Text {
                    text: change ? change.title : "Loading change package…"
                    color: Theme.ink
                    font.family: Theme.fontUi
                    font.pixelSize: 20
                    font.weight: Font.Bold
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }

                Text {
                    visible: change !== null
                    text: change
                        ? ("Manual: " + change.manual + "  ·  Author: " + change.author + "  ·  Reason: " + (change.reason || "—"))
                        : ""
                    color: Theme.muted
                    font.family: Theme.fontMono
                    font.pixelSize: 11
                    elide: Text.ElideRight
                    Layout.fillWidth: true
                }
            }

            DeskButton {
                visible: change !== null
                text: "Open manual"
                variant: "ghost"
                onClicked: root.openManual(change.manual)
            }

            DeskButton {
                visible: change && (change.status === "draft" || change.status === "edit")
                text: "Submit for review"
                variant: "primary"
                onClicked: root.runTransition("submit")
            }

            DeskButton {
                visible: change && change.status === "review"
                text: "Approve"
                variant: "primary"
                onClicked: root.runTransition("approve")
            }

            DeskButton {
                visible: change && (change.status === "review" || change.status === "approved" || change.status === "approval-requested")
                text: "Return to edit"
                variant: "ghost"
                onClicked: root.runReturnToEdit()
            }
        }

        // Notices / Errors
        Rectangle {
            visible: localError.length > 0
            Layout.fillWidth: true
            implicitHeight: cErr.implicitHeight + 14
            radius: Theme.radiusSm
            color: Qt.rgba(Theme.alert.r, Theme.alert.g, Theme.alert.b, 0.16)
            border.width: 1
            border.color: Theme.alert

            Text {
                id: cErr
                anchors.fill: parent
                anchors.margins: 7
                text: localError
                color: "#f29b94"
                font.family: Theme.fontUi
                font.pixelSize: 12
                wrapMode: Text.WordWrap
            }
        }

        // Section tabs + Edit / Review switcher
        RowLayout {
            Layout.fillWidth: true
            spacing: 8

            Repeater {
                model: (change && change.touched) ? change.touched : []
                delegate: DeskButton {
                    required property var modelData
                    text: modelData.id + " · " + modelData.title
                    active: root.activeSectionId === modelData.id
                    variant: "ghost"
                    onClicked: {
                        root.activeSectionId = modelData.id
                        root.loadActiveSection()
                    }
                }
            }

            Item { Layout.fillWidth: true }

            DeskButton {
                text: "Edit"
                active: root.activeTab === "edit"
                onClicked: {
                    root.activeTab = "edit"
                    root.loadActiveSection()
                }
            }

            DeskButton {
                text: "Review diff"
                active: root.activeTab === "review"
                onClicked: {
                    root.activeTab = "review"
                    root.loadActiveSection()
                }
            }
        }

        // EDIT TAB
        ColumnLayout {
            visible: root.activeTab === "edit"
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 10

            RowLayout {
                Layout.fillWidth: true
                spacing: 10

                Text {
                    text: root.dirty ? "Unsaved edits (Ctrl+S to save)" : (saveNotice || "Working copy matches disk.")
                    color: root.dirty ? Theme.amber : Theme.muted
                    font.family: Theme.fontMono
                    font.pixelSize: 11
                }

                Item { Layout.fillWidth: true }

                DeskButton {
                    text: saving ? "Saving…" : "Save section"
                    variant: "primary"
                    disabled: !root.dirty || saving
                    onClicked: root.saveSection()
                }
            }

            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                radius: Theme.radiusMd
                color: Theme.paper
                border.width: 1
                border.color: Theme.paperRule

                ScrollView {
                    anchors.fill: parent
                    anchors.margins: 16
                    clip: true

                    TextArea {
                        id: editorArea
                        width: parent.width
                        text: root.editedBody
                        onTextChanged: {
                            if (text !== root.editedBody) root.editedBody = text
                        }
                        wrapMode: TextArea.Wrap
                        color: Theme.paperInk
                        selectionColor: Theme.amber
                        selectedTextColor: "#0b0e12"
                        font.family: Theme.fontMono
                        font.pixelSize: 13
                        background: null
                    }
                }
            }
        }

        // REVIEW DIFF TAB
        RowLayout {
            visible: root.activeTab === "review"
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 14

            // Diff viewer
            Rectangle {
                Layout.fillWidth: true
                Layout.fillHeight: true
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ScrollView {
                    anchors.fill: parent
                    clip: true
                    contentWidth: availableWidth

                    ColumnLayout {
                        width: parent.width
                        spacing: 0

                        Repeater {
                            model: (reviewData && reviewData.rows) ? reviewData.rows : []
                            delegate: Rectangle {
                                required property var modelData
                                Layout.fillWidth: true
                                implicitHeight: Math.max(22, diffTxt.implicitHeight + 4)
                                color: {
                                    if (modelData.kind === "add") return Theme.diffAddBg
                                    if (modelData.kind === "del") return Theme.diffDelBg
                                    return "transparent"
                                }

                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: 8
                                    anchors.rightMargin: 8
                                    spacing: 8

                                    Text {
                                        Layout.preferredWidth: 34
                                        horizontalAlignment: Text.AlignRight
                                        text: modelData.old_line !== null && modelData.old_line !== undefined ? String(modelData.old_line) : ""
                                        color: Theme.faint
                                        font.family: Theme.fontMono
                                        font.pixelSize: 11
                                    }

                                    Text {
                                        Layout.preferredWidth: 34
                                        horizontalAlignment: Text.AlignRight
                                        text: modelData.new_line !== null && modelData.new_line !== undefined ? String(modelData.new_line) : ""
                                        color: Theme.faint
                                        font.family: Theme.fontMono
                                        font.pixelSize: 11
                                    }

                                    Text {
                                        Layout.preferredWidth: 14
                                        text: modelData.kind === "add" ? "+" : (modelData.kind === "del" ? "-" : " ")
                                        color: modelData.kind === "add" ? Theme.diffAddFg : (modelData.kind === "del" ? Theme.diffDelFg : Theme.faint)
                                        font.family: Theme.fontMono
                                        font.pixelSize: 11
                                        font.weight: Font.Bold
                                    }

                                    Text {
                                        id: diffTxt
                                        Layout.fillWidth: true
                                        text: modelData.text || ""
                                        color: modelData.kind === "add" ? Theme.diffAddFg : (modelData.kind === "del" ? Theme.diffDelFg : Theme.ink)
                                        font.family: Theme.fontMono
                                        font.pixelSize: 11
                                        wrapMode: Text.WrapAnywhere
                                    }
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: {
                                        if (modelData.new_line) root.newCommentLine = modelData.new_line
                                        else if (modelData.old_line) root.newCommentLine = modelData.old_line
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Review queries sidebar
            Rectangle {
                Layout.preferredWidth: 320
                Layout.fillHeight: true
                radius: Theme.radiusMd
                color: Theme.panel
                border.width: 1
                border.color: Theme.line

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: 12
                    spacing: 10

                    Text {
                        text: "REVIEW QUERIES (" + ((reviewData && reviewData.comments) ? reviewData.comments.length : 0) + ")"
                        color: Theme.amber
                        font.family: Theme.fontMono
                        font.pixelSize: 10
                        font.weight: Font.Bold
                        font.letterSpacing: 1.4
                    }

                    ScrollView {
                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        clip: true
                        contentWidth: availableWidth

                        ColumnLayout {
                            width: parent.width
                            spacing: 8

                            Text {
                                visible: !reviewData || !reviewData.comments || reviewData.comments.length === 0
                                text: "No review queries on this section yet."
                                color: Theme.faint
                                font.family: Theme.fontUi
                                font.pixelSize: 12
                            }

                            Repeater {
                                model: (reviewData && reviewData.comments) ? reviewData.comments : []
                                delegate: Rectangle {
                                    required property var modelData
                                    Layout.fillWidth: true
                                    implicitHeight: qCol.implicitHeight + 16
                                    radius: Theme.radiusSm
                                    color: Theme.panelAlt
                                    border.width: 1
                                    border.color: Theme.line

                                    ColumnLayout {
                                        id: qCol
                                        anchors.fill: parent
                                        anchors.margins: 8
                                        spacing: 4

                                        RowLayout {
                                            Layout.fillWidth: true
                                            Text {
                                                text: "L" + modelData.line + " · " + modelData.author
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

                    // Add query composer
                    ColumnLayout {
                        visible: reviewData && reviewData.can_comment
                        Layout.fillWidth: true
                        spacing: 6

                        Text {
                            text: "ADD QUERY AT LINE " + root.newCommentLine + " (click a diff row)"
                            color: Theme.muted
                            font.family: Theme.fontMono
                            font.pixelSize: 10
                        }

                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 62
                            radius: Theme.radiusSm
                            color: Theme.panelAlt
                            border.width: 1
                            border.color: qInput.activeFocus ? Theme.amber : Theme.line

                            TextArea {
                                id: qInput
                                anchors.fill: parent
                                anchors.margins: 6
                                text: root.newCommentBody
                                onTextChanged: root.newCommentBody = text
                                wrapMode: TextArea.Wrap
                                color: Theme.ink
                                font.family: Theme.fontUi
                                font.pixelSize: 12
                                background: null
                                placeholderText: "Leave a review query…"
                                placeholderTextColor: Theme.faint
                            }
                        }

                        DeskButton {
                            Layout.fillWidth: true
                            text: "Post query"
                            variant: "primary"
                            disabled: root.newCommentBody.trim().length === 0
                            onClicked: root.postReviewQuery()
                        }
                    }
                }
            }
        }
    }
}
