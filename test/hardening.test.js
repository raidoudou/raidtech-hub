import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { startHub, sessionCookie } from "./helpers.js"

const PASSWORD = "correct horse battery"

async function adminSession(hub) {
    const response = await hub.request("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify({ code: hub.setupCode(), username: "admin", password: PASSWORD })
    })
    assert.equal(response.status, 201)
    return sessionCookie(response)
}

async function isSignedIn(hub, cookie) {
    const me = await (await hub.request("/api/auth/me", { headers: { Cookie: cookie } })).json()
    return me.authenticated === true
}

test("only a same-origin POST to /auth/logout ends the session", async () => {
    const hub = await startHub()
    try {
        const cookie = await adminSession(hub)

        // A link or image on another site: GET only goes back home.
        const link = await fetch(`${hub.url}/auth/logout`, {
            headers: { Cookie: cookie },
            redirect: "manual"
        })
        assert.equal(link.status, 302)
        assert.equal(await isSignedIn(hub, cookie), true)

        // A form on another site.
        const crossSite = await fetch(`${hub.url}/auth/logout`, {
            method: "POST",
            headers: { Cookie: cookie, Origin: "https://evil.example" }
        })
        assert.equal(crossSite.status, 403)
        assert.equal(await isSignedIn(hub, cookie), true)

        const sameOrigin = await hub.request("/auth/logout", { method: "POST", headers: { Cookie: cookie } })
        assert.equal(sameOrigin.status, 200)
        assert.equal(await isSignedIn(hub, cookie), false)
    } finally {
        await hub.stop()
    }
})

test("internal errors are not sent to the client", async () => {
    const hub = await startHub()
    try {
        const cookie = await adminSession(hub)
        const services = await (await hub.request("/api/services")).json()

        // Make the config unreadable: the next write fails with a system error.
        fs.rmSync(hub.configFile)
        fs.mkdirSync(hub.configFile)

        const response = await hub.request("/api/services/reorder", {
            method: "PUT",
            headers: { Cookie: cookie },
            body: JSON.stringify({ order: services.map(service => service.id) })
        })
        assert.equal(response.status, 500)
        const body = await response.json()
        assert.doesNotMatch(body.error, /EISDIR|EACCES|ENOENT|hub-test-/)
    } finally {
        await hub.stop()
    }
})
