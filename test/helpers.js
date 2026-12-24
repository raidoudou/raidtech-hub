// Test helpers: start a real Hub server in a child process, with its own
// temporary data and config, and a fake ShipShipShip API.

import { spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

let nextPort = 41000 + Math.floor(Math.random() * 2000)

export async function startHub(env = {}) {
    const port = nextPort++
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hub-test-"))
    const configFile = path.join(dir, "config.json")
    fs.copyFileSync(path.join(root, "public", "config", "config.json"), configFile)

    const url = `http://127.0.0.1:${port}`
    const child = spawn(process.execPath, ["server.js"], {
        cwd: root,
        env: {
            PATH: process.env.PATH,
            SESSION_SECRET: "test-secret-0123456789abcdef0123456789abcdef",
            PORT: String(port),
            DATA_DIR: path.join(dir, "data"),
            DIST_DIR: dir,
            CONFIG_FILE: configFile,
            TRUST_PROXY: "false",
            COOKIE_SECURE: "false",
            ...env
        },
        stdio: ["ignore", "pipe", "pipe"]
    })

    let logs = ""
    child.stdout.on("data", chunk => (logs += chunk))
    child.stderr.on("data", chunk => (logs += chunk))

    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Hub did not start:\n${logs}`)), 10000)
        const check = () => {
            if (logs.includes("listening on port")) {
                clearTimeout(timer)
                resolve()
            }
        }
        child.stdout.on("data", check)
        child.on("exit", code => reject(new Error(`Hub exited with ${code}:\n${logs}`)))
    })

    return {
        url,
        dir,
        configFile,
        get logs() {
            return logs
        },
        setupCode: () => logs.match(/Setup code: ([0-9A-F]+)/)?.[1],
        request: (pathname, options = {}) =>
            fetch(url + pathname, {
                ...options,
                headers: { Origin: url, "Content-Type": "application/json", ...(options.headers || {}) }
            }),
        stop: () =>
            new Promise(resolve => {
                child.once("exit", () => {
                    fs.rmSync(dir, { recursive: true, force: true })
                    resolve()
                })
                child.kill()
            })
    }
}

export function sessionCookie(response) {
    return response.headers.get("set-cookie")?.split(";")[0]
}

// Fake ShipShipShip API: handler(req, body) returns { status, json }.
export async function startFakeRoadmap(handler) {
    const calls = []
    const server = http.createServer(async (req, res) => {
        let body = ""
        for await (const chunk of req) body += chunk
        calls.push({ method: req.method, url: req.url, headers: req.headers })
        const { status = 200, json = {} } = handler(req, body) || {}
        res.writeHead(status, { "Content-Type": "application/json" })
        res.end(JSON.stringify(json))
    })
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
    return {
        url: `http://127.0.0.1:${server.address().port}`,
        calls,
        stop: () => new Promise(resolve => server.close(resolve))
    }
}
