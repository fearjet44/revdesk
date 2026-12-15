import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell

ShellRoot {
    id: shell

    Backend {
        id: backend
    }

    FloatingWindow {
        id: win

        title: "REVDESK — Controlled Manual Desk"
        implicitWidth: 1320
        implicitHeight: 860
        minimumSize: Qt.size(960, 620)
        color: Theme.bg
        visible: true

        onClosed: {
            backend.shutdown()
            Qt.quit()
        }

        // Route state: home | manual | section | change | issue | doctor
        property string route: "home"
        property string selectedManualId: ""
        property string selectedSectionId: ""
        property string selectedChangeId: ""
        property string selectedIssueId: ""
        property string railFilter: ""

        function openHome() {
            route = "home"
        }

        function openManual(manualId) {
            selectedManualId = manualId
            route = "manual"
        }

        function openSection(manualId, sectionId) {
            selectedManualId = manualId
            selectedSectionId = sectionId
            route = "section"
        }

        function openChange(changeId) {
            selectedChangeId = changeId
            route = "change"
        }

        function openIssue(issueId) {
            selectedIssueId = issueId
            route = "issue"
        }

        function openDoctor() {
            route = "doctor"
        }

        function openChangesList() {
            const all = (backend.desk && backend.desk.changes) ? backend.desk.changes : []
            const q = railFilter.trim().toLowerCase()
            return all.filter(c => {
                if (c.status === "launched" || c.status === "withdrawn") return false
                if (!q) return true
                return (c.id + " " + c.title + " " + c.manual + " " + c.status).toLowerCase().indexOf(q) >= 0
            })
        }

        function filteredManuals() {
            const all = (backend.desk && backend.desk.manuals) ? backend.desk.manuals : []
            const q = railFilter.trim().toLowerCase()
            if (!q) return all
            return all.filter(m => (m.id + " " + m.abbrev + " " + m.title).toLowerCase().indexOf(q) >= 0)
        }

        function currentIssuedBooks() {
            const manuals = (backend.desk && backend.desk.manuals) ? backend.desk.manuals : []
            const issues = (backend.desk && backend.desk.issues) ? backend.desk.issues : []
            const active = {}
            for (let i = 0; i < manuals.length; i++) {
                if (manuals[i].current_issued) active[manuals[i].current_issued] = manuals[i]
            }
            const q = railFilter.trim().toLowerCase()
            return issues.filter(iss => {
                if (!active[iss.id]) return false
                if (!q) return true
                return (iss.id + " " + iss.manual + " " + (iss.summary || "")).toLowerCase().indexOf(q) >= 0
            })
        }

        function manualForId(manualId) {
            const manuals = (backend.desk && backend.desk.manuals) ? backend.desk.manuals : []
            for (let i = 0; i < manuals.length; i++) {
                if (manuals[i].id === manualId) return manuals[i]
            }
            return null
        }

        // Global shortcuts
        Shortcut {
            sequence: "Ctrl+R"
            onActivated: backend.refreshAll()
        }
        Shortcut {
            sequence: "Ctrl+K"
            onActivated: {
                filterInput.forceActiveFocus()
                filterInput.selectAll()
            }
        }
        Shortcut {
            sequence: "Ctrl+1"
            onActivated: win.openHome()
        }
        Shortcut {
            sequence: "Ctrl+2"
            onActivated: win.openDoctor()
        }
        Shortcut {
            sequence: "Escape"
            onActivated: {
                if (win.railFilter.length > 0) win.railFilter = ""
            }
        }

        ColumnLayout {
            anchors.fill: parent
            spacing: 0

            // Masthead
            Rectangle {
                Layout.fillWidth: true
                Layout.preferredHeight: 50
                color: Theme.mast

                Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    height: 1
                    color: Theme.line
                }

                RowLayout {
                    anchors.fill: parent
                    anchors.leftMargin: 18
                    anchors.rightMargin: 18
                    spacing: 14

                    Item {
                        implicitWidth: brandRow.implicitWidth
                        implicitHeight: brandRow.implicitHeight

                        Row {
                            id: brandRow
                            spacing: 10

                            Text {
                                text: "REVDESK"
                                color: Theme.ink
                                font.family: Theme.fontUi
                                font.pixelSize: 14
                                font.weight: Font.Bold
                                font.letterSpacing: 3
                                anchors.verticalCenter: parent.verticalCenter
                            }

                            Text {
                                text: "CONTROLLED MANUAL DESK"
                                color: Theme.muted
                                font.family: Theme.fontUi
                                font.pixelSize: 10
                                font.letterSpacing: 2
                                anchors.verticalCenter: parent.verticalCenter
                            }
                        }

                        MouseArea {
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: win.openHome()
                        }
                    }

                    StatusBadge {
                        text: "QUICKSHELL"
                        accent: Theme.amber
                    }

                    Item { Layout.fillWidth: true }

                    DeskButton {
                        text: backend.busy ? "Refreshing…" : "Refresh"
                        variant: "ghost"
                        disabled: !backend.ready || backend.busy
                        onClicked: backend.refreshAll()
                    }

                    DeskButton {
                        text: (backend.doctor && !backend.doctor.ok) ? "Prerequisites (!)" : "Prerequisites"
                        variant: (backend.doctor && !backend.doctor.ok) ? "danger" : "ghost"
                        active: win.route === "doctor"
                        onClicked: win.openDoctor()
                    }

                    Text {
                        text: (backend.library && backend.library.bound)
                            ? "BOUND LIBRARY · NO AUTH"
                            : "LOCAL LIBRARY · NO AUTH · FILE-BACKED"
                        color: Theme.muted
                        font.family: Theme.fontMono
                        font.pixelSize: 10
                    }
                }
            }

            // Main desk grid (Left rail + Stage)
            RowLayout {
                Layout.fillWidth: true
                Layout.fillHeight: true
                spacing: 0

                // Left rail
                Rectangle {
                    Layout.preferredWidth: 280
                    Layout.fillHeight: true
                    color: Theme.rail

                    Rectangle {
                        anchors.top: parent.top
                        anchors.bottom: parent.bottom
                        anchors.right: parent.right
                        width: 1
                        color: Theme.line
                    }

                    ColumnLayout {
                        anchors.fill: parent
                        anchors.margins: 12
                        spacing: 12

                        // Filter input
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 32
                            radius: Theme.radiusSm
                            color: Theme.panel
                            border.width: 1
                            border.color: filterInput.activeFocus ? Theme.amber : Theme.line

                            TextInput {
                                id: filterInput
                                anchors.fill: parent
                                anchors.leftMargin: 10
                                anchors.rightMargin: 10
                                verticalAlignment: TextInput.AlignVCenter
                                color: Theme.ink
                                selectionColor: Theme.amber
                                selectedTextColor: "#0b0e12"
                                font.family: Theme.fontUi
                                font.pixelSize: 12
                                text: win.railFilter
                                onTextChanged: win.railFilter = text

                                Text {
                                    anchors.fill: parent
                                    verticalAlignment: Text.AlignVCenter
                                    text: "Filter manuals & changes (Ctrl+K)"
                                    color: Theme.faint
                                    font: filterInput.font
                                    visible: filterInput.text.length === 0
                                }
                            }
                        }

                        ScrollView {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            clip: true
                            contentWidth: availableWidth

                            ColumnLayout {
                                width: parent.width
                                spacing: 18

                                // Manuals block
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 4

                                    Text {
                                        text: "MANUALS"
                                        color: Theme.muted
                                        font.family: Theme.fontMono
                                        font.pixelSize: 10
                                        font.weight: Font.DemiBold
                                        font.letterSpacing: 1.5
                                    }

                                    Repeater {
                                        model: win.filteredManuals()
                                        delegate: Rectangle {
                                            required property var modelData
                                            readonly property bool selected:
                                                (win.route === "manual" || win.route === "section") &&
                                                win.selectedManualId === modelData.id

                                            Layout.fillWidth: true
                                            Layout.preferredHeight: 44
                                            radius: Theme.radiusSm
                                            color: selected ? Theme.panelAlt : (mArea.containsMouse ? Theme.panel : "transparent")
                                            border.width: 1
                                            border.color: selected ? Theme.amber : "transparent"

                                            RowLayout {
                                                anchors.fill: parent
                                                anchors.leftMargin: 8
                                                anchors.rightMargin: 8
                                                spacing: 8

                                                ColumnLayout {
                                                    Layout.fillWidth: true
                                                    spacing: 1

                                                    Text {
                                                        text: modelData.abbrev
                                                        color: selected ? Theme.amber : Theme.ink
                                                        font.family: Theme.fontMono
                                                        font.pixelSize: 11
                                                        font.weight: Font.Bold
                                                    }

                                                    Text {
                                                        Layout.fillWidth: true
                                                        text: modelData.title
                                                        color: Theme.muted
                                                        font.family: Theme.fontUi
                                                        font.pixelSize: 11
                                                        elide: Text.ElideRight
                                                    }
                                                }

                                                Text {
                                                    text: modelData.current_issued || ("R" + modelData.next_revision + "?")
                                                    color: Theme.faint
                                                    font.family: Theme.fontMono
                                                    font.pixelSize: 10
                                                }
                                            }

                                            MouseArea {
                                                id: mArea
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                cursorShape: Qt.PointingHandCursor
                                                onClicked: win.openManual(modelData.id)
                                            }
                                        }
                                    }
                                }

                                // Open changes block
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 4

                                    Text {
                                        text: "OPEN CHANGES"
                                        color: Theme.muted
                                        font.family: Theme.fontMono
                                        font.pixelSize: 10
                                        font.weight: Font.DemiBold
                                        font.letterSpacing: 1.5
                                    }

                                    Text {
                                        visible: win.openChangesList().length === 0
                                        text: "None on the desk."
                                        color: Theme.faint
                                        font.family: Theme.fontUi
                                        font.pixelSize: 12
                                        leftPadding: 4
                                    }

                                    Repeater {
                                        model: win.openChangesList()
                                        delegate: Rectangle {
                                            required property var modelData
                                            readonly property bool selected:
                                                win.route === "change" && win.selectedChangeId === modelData.id

                                            Layout.fillWidth: true
                                            Layout.preferredHeight: 50
                                            radius: Theme.radiusSm
                                            color: selected ? Theme.panelAlt : (cArea.containsMouse ? Theme.panel : "transparent")
                                            border.width: 1
                                            border.color: selected ? Theme.amber : "transparent"

                                            ColumnLayout {
                                                anchors.fill: parent
                                                anchors.margins: 8
                                                spacing: 3

                                                RowLayout {
                                                    Layout.fillWidth: true
                                                    spacing: 6

                                                    Text {
                                                        text: modelData.id
                                                        color: selected ? Theme.amber : Theme.ink
                                                        font.family: Theme.fontMono
                                                        font.pixelSize: 11
                                                        font.weight: Font.Bold
                                                    }

                                                    Item { Layout.fillWidth: true }

                                                    StatusBadge {
                                                        text: modelData.status
                                                        accent: Theme.statusColor(modelData.status)
                                                    }
                                                }

                                                Text {
                                                    Layout.fillWidth: true
                                                    text: modelData.title
                                                    color: Theme.muted
                                                    font.family: Theme.fontUi
                                                    font.pixelSize: 11
                                                    elide: Text.ElideRight
                                                }
                                            }

                                            MouseArea {
                                                id: cArea
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                cursorShape: Qt.PointingHandCursor
                                                onClicked: win.openChange(modelData.id)
                                            }
                                        }
                                    }
                                }

                                // Issued books block
                                ColumnLayout {
                                    Layout.fillWidth: true
                                    spacing: 4

                                    Text {
                                        text: "ISSUED"
                                        color: Theme.muted
                                        font.family: Theme.fontMono
                                        font.pixelSize: 10
                                        font.weight: Font.DemiBold
                                        font.letterSpacing: 1.5
                                    }

                                    Repeater {
                                        model: win.currentIssuedBooks()
                                        delegate: Rectangle {
                                            required property var modelData
                                            readonly property bool selected:
                                                win.route === "issue" && win.selectedIssueId === modelData.id
                                            readonly property var manualObj: win.manualForId(modelData.manual)

                                            Layout.fillWidth: true
                                            Layout.preferredHeight: 44
                                            radius: Theme.radiusSm
                                            color: selected ? Theme.panelAlt : (iArea.containsMouse ? Theme.panel : "transparent")
                                            border.width: 1
                                            border.color: selected ? Theme.amber : "transparent"

                                            RowLayout {
                                                anchors.fill: parent
                                                anchors.leftMargin: 8
                                                anchors.rightMargin: 8
                                                spacing: 8

                                                ColumnLayout {
                                                    Layout.fillWidth: true
                                                    spacing: 1

                                                    Text {
                                                        text: manualObj ? manualObj.abbrev : modelData.id
                                                        color: selected ? Theme.amber : Theme.ink
                                                        font.family: Theme.fontMono
                                                        font.pixelSize: 11
                                                        font.weight: Font.Bold
                                                    }

                                                    Text {
                                                        Layout.fillWidth: true
                                                        text: manualObj ? manualObj.title : modelData.summary
                                                        color: Theme.muted
                                                        font.family: Theme.fontUi
                                                        font.pixelSize: 11
                                                        elide: Text.ElideRight
                                                    }
                                                }

                                                Text {
                                                    text: modelData.id
                                                    color: Theme.ok
                                                    font.family: Theme.fontMono
                                                    font.pixelSize: 10
                                                }
                                            }

                                            MouseArea {
                                                id: iArea
                                                anchors.fill: parent
                                                hoverEnabled: true
                                                cursorShape: Qt.PointingHandCursor
                                                onClicked: win.openIssue(modelData.id)
                                            }
                                        }
                                    }
                                }
                            }
                        }

                        // Footer connection status
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: 28
                            radius: Theme.radiusSm
                            color: Theme.panel
                            border.width: 1
                            border.color: Theme.line

                            RowLayout {
                                anchors.fill: parent
                                anchors.leftMargin: 8
                                anchors.rightMargin: 8
                                spacing: 6

                                Rectangle {
                                    width: 7
                                    height: 7
                                    radius: 4
                                    color: backend.ready ? Theme.ok : Theme.amber
                                }

                                Text {
                                    Layout.fillWidth: true
                                    text: backend.statusText
                                    color: Theme.muted
                                    font.family: Theme.fontMono
                                    font.pixelSize: 10
                                    elide: Text.ElideMiddle
                                }
                            }
                        }
                    }
                }

                // Main Stage
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: 0

                    // Missing prerequisites banner
                    Rectangle {
                        visible: backend.doctor !== null && !backend.doctor.ok && win.route !== "doctor"
                        Layout.fillWidth: true
                        Layout.preferredHeight: 36
                        color: Qt.rgba(Theme.caution.r, Theme.caution.g, Theme.caution.b, 0.16)

                        Rectangle {
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.bottom: parent.bottom
                            height: 1
                            color: Theme.caution
                        }

                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 20
                            anchors.rightMargin: 20

                            Text {
                                text: "Some tools Revdesk needs are missing."
                                color: Theme.ink
                                font.family: Theme.fontUi
                                font.pixelSize: 12
                            }

                            Item { Layout.fillWidth: true }

                            DeskButton {
                                text: "See prerequisites"
                                variant: "ghost"
                                onClicked: win.openDoctor()
                            }
                        }
                    }

                    // Global error banner
                    Rectangle {
                        visible: backend.error.length > 0
                        Layout.fillWidth: true
                        Layout.preferredHeight: 36
                        color: Qt.rgba(Theme.alert.r, Theme.alert.g, Theme.alert.b, 0.18)

                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 20
                            anchors.rightMargin: 20

                            Text {
                                Layout.fillWidth: true
                                text: backend.error
                                color: "#f29b94"
                                font.family: Theme.fontUi
                                font.pixelSize: 12
                                elide: Text.ElideRight
                            }

                            DeskButton {
                                text: "Dismiss"
                                variant: "ghost"
                                onClicked: backend.error = ""
                            }
                        }
                    }

                    // Active route view
                    Item {
                        Layout.fillWidth: true
                        Layout.fillHeight: true

                        HomeView {
                            anchors.fill: parent
                            visible: win.route === "home"
                            desk: backend.desk
                            library: backend.library
                            onOpenManual: id => win.openManual(id)
                            onOpenChange: id => win.openChange(id)
                            onOpenIssue: id => win.openIssue(id)
                        }

                        ManualView {
                            anchors.fill: parent
                            visible: win.route === "manual"
                            backend: backend
                            manualId: win.route === "manual" ? win.selectedManualId : ""
                            onOpenSection: (mId, sId) => win.openSection(mId, sId)
                            onOpenChange: cId => win.openChange(cId)
                            onOpenIssue: iId => win.openIssue(iId)
                        }

                        SectionView {
                            anchors.fill: parent
                            visible: win.route === "section"
                            backend: backend
                            manualId: win.route === "section" ? win.selectedManualId : ""
                            sectionId: win.route === "section" ? win.selectedSectionId : ""
                            onBackToManual: mId => win.openManual(mId)
                            onOpenChange: cId => win.openChange(cId)
                        }

                        ChangeView {
                            anchors.fill: parent
                            visible: win.route === "change"
                            backend: backend
                            changeId: win.route === "change" ? win.selectedChangeId : ""
                            onOpenManual: mId => win.openManual(mId)
                        }

                        IssueView {
                            anchors.fill: parent
                            visible: win.route === "issue"
                            backend: backend
                            issueId: win.route === "issue" ? win.selectedIssueId : ""
                            onOpenSection: (mId, sId) => win.openSection(mId, sId)
                            onOpenManual: mId => win.openManual(mId)
                        }

                        DoctorView {
                            anchors.fill: parent
                            visible: win.route === "doctor"
                            backend: backend
                        }
                    }
                }
            }
        }
    }
}
