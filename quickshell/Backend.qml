import QtQuick
import Quickshell
import Quickshell.Io

Item {
    id: root

    property string apiUrl: ""
    property bool ready: false
    property bool busy: false
    property string error: ""
    property string statusText: "Starting local desk server…"

    property var desk: ({ manuals: [], changes: [], issues: [], trs: [] })
    property var library: null
    property var doctor: null

    readonly property string externalUrl: (Quickshell.env("REVDESK_API_URL") || "").trim().replace(/\/+$/, "")
    readonly property string appRoot: {
        const fromEnv = (Quickshell.env("REVDESK_APP_ROOT") || "").trim()
        if (fromEnv.length > 0) return fromEnv
        // shellDir points at <repo>/quickshell
        return Quickshell.shellDir.replace(/\/quickshell\/?$/, "")
    }
    readonly property string nodeBin: (Quickshell.env("REVDESK_NODE") || "").trim() || "node"

    signal deskRefreshed()

    Component.onCompleted: {
        if (externalUrl.length > 0) {
            apiUrl = externalUrl
            ready = true
            statusText = "Connected to " + apiUrl
            refreshAll()
        } else {
            sidecar.running = true
        }
    }

    function shutdown() {
        if (sidecar.running) sidecar.running = false
    }

    Process {
        id: sidecar
        running: false
        stdinEnabled: true
        workingDirectory: root.appRoot
        command: [
            root.nodeBin,
            "--experimental-strip-types",
            root.appRoot + "/server/standalone.ts",
            "--api-only",
            "--port",
            "0"
        ]
        environment: {
            let env = ({ REVDESK_EXIT_ON_STDIN_CLOSE: "1", REVDESK_APP_ROOT: root.appRoot })
            const dataDir = (Quickshell.env("REVDESK_DATA") || "").trim()
            if (dataDir.length > 0) env.REVDESK_DATA = dataDir
            return env
        }

        stdout: SplitParser {
            onRead: data => {
                const line = data.trim()
                if (line.indexOf("REVDESK_LISTENING ") === 0) {
                    root.apiUrl = line.slice("REVDESK_LISTENING ".length).replace(/\/+$/, "")
                    root.ready = true
                    root.error = ""
                    root.statusText = "Local loopback · " + root.apiUrl
                    root.refreshAll()
                }
            }
        }

        stderr: SplitParser {
            onRead: data => {
                const line = data.trim()
                if (line.length > 0 && !root.ready) {
                    root.error = line
                }
            }
        }

        onExited: (code, status) => {
            if (code !== 0 && !root.ready) {
                root.error = root.error || ("Local desk server exited with code " + code)
                root.statusText = "Server stopped"
            }
        }
    }

    function request(method, path, body, onSuccess, onError) {
        if (!ready || apiUrl.length === 0) {
            if (onError) onError("Desk server is not ready yet.")
            return
        }
        const xhr = new XMLHttpRequest()
        xhr.open(method, apiUrl + path)
        xhr.setRequestHeader("Accept", "application/json")
        if (body !== undefined && body !== null) {
            xhr.setRequestHeader("Content-Type", "application/json")
        }
        xhr.onreadystatechange = function() {
            if (xhr.readyState !== XMLHttpRequest.DONE) return
            let parsed = null
            try {
                parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null
            } catch (e) {
                parsed = null
            }
            if (xhr.status >= 200 && xhr.status < 300) {
                if (onSuccess) onSuccess(parsed)
            } else {
                const msg = (parsed && parsed.error) ? parsed.error : ("Request failed (" + xhr.status + ")")
                if (onError) onError(msg)
                else root.error = msg
            }
        }
        xhr.send(body !== undefined && body !== null ? JSON.stringify(body) : null)
    }

    function refreshAll() {
        if (!ready) return
        busy = true
        let pending = 3
        function done() {
            pending -= 1
            if (pending <= 0) {
                busy = false
                deskRefreshed()
            }
        }
        request("GET", "/api/desk", null, data => {
            desk = data || ({ manuals: [], changes: [], issues: [], trs: [] })
            error = ""
            done()
        }, err => {
            error = err
            done()
        })
        request("GET", "/api/config", null, data => {
            library = data
            done()
        }, () => done())
        request("GET", "/api/doctor", null, data => {
            doctor = data
            done()
        }, () => done())
    }

    function getManual(id, onSuccess, onError) {
        request("GET", "/api/manuals/" + encodeURIComponent(id), null, onSuccess, onError)
    }

    function getLaunched(id, onSuccess, onError) {
        request("GET", "/api/launched/" + encodeURIComponent(id), null, onSuccess, onError)
    }

    function getIssuedSection(manualId, sectionId, onSuccess, onError) {
        request(
            "GET",
            "/api/manuals/" + encodeURIComponent(manualId) + "/sections/" + encodeURIComponent(sectionId),
            null,
            onSuccess,
            onError
        )
    }

    function getFindings(manualId, sectionId, onSuccess, onError) {
        request(
            "GET",
            "/api/manuals/" + encodeURIComponent(manualId) + "/sections/" + encodeURIComponent(sectionId) + "/findings",
            null,
            onSuccess,
            onError
        )
    }

    function getChange(id, onSuccess, onError) {
        request("GET", "/api/changes/" + encodeURIComponent(id), null, onSuccess, onError)
    }

    function startChange(payload, onSuccess, onError) {
        request("POST", "/api/changes", payload, data => {
            refreshAll()
            if (onSuccess) onSuccess(data)
        }, onError)
    }

    function getWorkingSection(changeId, sectionId, onSuccess, onError) {
        request(
            "GET",
            "/api/changes/" + encodeURIComponent(changeId) + "/sections/" + encodeURIComponent(sectionId),
            null,
            onSuccess,
            onError
        )
    }

    function saveWorkingSection(changeId, sectionId, markdown, onSuccess, onError) {
        request(
            "PUT",
            "/api/changes/" + encodeURIComponent(changeId) + "/sections/" + encodeURIComponent(sectionId),
            { markdown: markdown },
            data => {
                refreshAll()
                if (onSuccess) onSuccess(data)
            },
            onError
        )
    }

    function getReviewSection(changeId, sectionId, onSuccess, onError) {
        request(
            "GET",
            "/api/changes/" + encodeURIComponent(changeId) + "/sections/" + encodeURIComponent(sectionId) + "/review",
            null,
            onSuccess,
            onError
        )
    }

    function addComment(changeId, payload, onSuccess, onError) {
        request("POST", "/api/changes/" + encodeURIComponent(changeId) + "/comments", payload, onSuccess, onError)
    }

    function transitionChange(changeId, action, onSuccess, onError) {
        request("POST", "/api/changes/" + encodeURIComponent(changeId) + "/transition", { action: action }, data => {
            refreshAll()
            if (onSuccess) onSuccess(data)
        }, onError)
    }

    function returnToEdit(changeId, onSuccess, onError) {
        request("POST", "/api/changes/" + encodeURIComponent(changeId) + "/return-to-edit", {}, data => {
            refreshAll()
            if (onSuccess) onSuccess(data)
        }, onError)
    }

    function withdrawChange(changeId, why, onSuccess, onError) {
        request("POST", "/api/changes/" + encodeURIComponent(changeId) + "/withdraw", { why: why }, data => {
            refreshAll()
            if (onSuccess) onSuccess(data)
        }, onError)
    }

    function getIssue(id, onSuccess, onError) {
        request("GET", "/api/issues/" + encodeURIComponent(id), null, onSuccess, onError)
    }

    function openIssuePdf(issueId, kind) {
        if (!ready) return
        const suffix = kind ? ("?kind=" + encodeURIComponent(kind)) : ""
        Quickshell.execDetached(["xdg-open", apiUrl + "/api/issues/" + encodeURIComponent(issueId) + "/pdf" + suffix])
    }

    function openManualPdf(manualId, kind) {
        if (!ready) return
        const suffix = kind ? ("?kind=" + encodeURIComponent(kind)) : ""
        Quickshell.execDetached(["xdg-open", apiUrl + "/api/manuals/" + encodeURIComponent(manualId) + "/pdf" + suffix])
    }
}
