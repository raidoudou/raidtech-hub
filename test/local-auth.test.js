import { test } from "node:test"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import path from "node:path"
import { startHub } from "./helpers.js"

const PASSWORD = "correct horse battery"

async function setup(hub, username = "admin") {
    return hub.request("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify({ code: hub.setupCode(), username, password: PASSWORD })
    })
}

test("parallel failed logins cannot exceed the 5-attempt limit", async () => {
    const hub = await startHub()
    try {
        assert.equal((await setup(hub)).status, 201)

        const responses = await Promise.all(
            Array.from({ length: 10 }, () =>
                hub.request("/api/auth/login", {
                    method: "POST",
                    body: JSON.stringify({ username: "admin", password: "wrong password!" })
                })
            )
        )
        const statuses = responses.map(response => response.status)
        assert.ok(
            statuses.every(status => [401, 429, 503].includes(status)),
            statuses.join(",")
        )

        // Then 10 more, one by one: in total, at most 5 passwords are checked.
        for (let i = 0; i < 10; i++) {
            const response = await hub.request("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ username: "admin", password: "wrong password!" })
            })
            statuses.push(response.status)
        }
        const checked = statuses.filter(status => status === 401).length
        assert.ok(checked <= 5, `${checked} passwords were checked: ${statuses.join(",")}`)

        // The limit holds afterwards, even with the right password.
        const blocked = await hub.request("/api/auth/login", {
            method: "POST",
            body: JSON.stringify({ username: "admin", password: PASSWORD })
        })
        assert.equal(blocked.status, 429)
    } finally {
        await hub.stop()
    }
})

test("a successful login resets the failure counter", async () => {
    const hub = await startHub()
    try {
        assert.equal((await setup(hub)).status, 201)
        const login = password =>
            hub.request("/api/auth/login", {
                method: "POST",
                body: JSON.stringify({ username: "admin", password })
            })

        for (let i = 0; i < 4; i++) assert.equal((await login("wrong password!")).status, 401)
        assert.equal((await login(PASSWORD)).status, 200)
        for (let i = 0; i < 4; i++) assert.equal((await login("wrong password!")).status, 401)
    } finally {
        await hub.stop()
    }
})

test("two simultaneous setups create a single administrator", async () => {
    const hub = await startHub()
    try {
        const responses = await Promise.all([setup(hub, "first"), setup(hub, "second")])
        const statuses = responses.map(response => response.status).sort()

        assert.deepEqual(statuses, [201, 409])

        const db = new DatabaseSync(path.join(hub.dir, "data", "hub.db"))
        const { count } = db.prepare("SELECT COUNT(*) AS count FROM admins").get()
        db.close()
        assert.equal(count, 1)
    } finally {
        await hub.stop()
    }
})
