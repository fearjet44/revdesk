pragma Singleton
import QtQuick

QtObject {
    // Revdesk Controlled Manual Desk palette (mirrors src/index.css)
    readonly property color bg: "#0b0e12"
    readonly property color mast: "#0c1016"
    readonly property color rail: "#0e1218"
    readonly property color panel: "#141a22"
    readonly property color panelAlt: "#1a212b"
    readonly property color hover: "#202936"
    readonly property color line: "#2a3340"
    readonly property color lineStrong: "#3d4a5c"

    readonly property color ink: "#e6e1d4"
    readonly property color muted: "#8c8678"
    readonly property color faint: "#5c574c"

    readonly property color amber: "#e0a01a"
    readonly property color steel: "#6a8aa6"
    readonly property color ok: "#3c9a6e"
    readonly property color alert: "#c43c32"
    readonly property color caution: "#d4891a"
    readonly property color note: "#3d7ea6"

    // Warm paper surface for manual leaf reading & editing
    readonly property color paper: "#f3eee2"
    readonly property color paperRule: "#d7d0bf"
    readonly property color paperInk: "#1c1a14"
    readonly property color paperMuted: "#5e584a"
    readonly property color stamp: "#9a2a24"

    // Diff tint colors
    readonly property color diffAddBg: "#13291e"
    readonly property color diffAddFg: "#7fd6a6"
    readonly property color diffDelBg: "#2e1515"
    readonly property color diffDelFg: "#f08a82"

    readonly property string fontUi: "IBM Plex Sans"
    readonly property string fontMono: "IBM Plex Mono"

    readonly property int radiusSm: 4
    readonly property int radiusMd: 6

    function statusColor(status) {
        switch (status) {
        case "launched":
        case "approved":
        case "ready-to-launch":
            return ok
        case "review":
        case "approval-requested":
            return amber
        case "edit":
            return caution
        case "withdrawn":
            return alert
        default:
            return steel
        }
    }

    function controlLabel(controlClass) {
        switch (controlClass) {
        case "faa-approved":
            return "FAA APPROVED"
        case "faa-accepted":
            return "FAA ACCEPTED"
        case "third-party":
            return "THIRD-PARTY"
        case "internal":
            return "INTERNAL"
        default:
            return (controlClass || "").toUpperCase()
        }
    }

    function managedLabel(kind) {
        switch (kind) {
        case "ror":
            return "MANAGED · ROR"
        case "lep":
            return "MANAGED · LEP"
        case "les":
            return "MANAGED · LES"
        case "toc":
            return "MANAGED · TOC"
        default:
            return ""
        }
    }
}
