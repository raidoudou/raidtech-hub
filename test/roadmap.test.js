import { test } from "node:test"
import assert from "node:assert/strict"
import { startHub, startFakeRoadmap } from "./helpers.js"

// A ShipShipShip that leaks internal fields and fails on demand.
function fakeShipShipShip() {
    let failWith = null
    const roadmap = startFakeRoadmap(req => {
        if (failWith) return failWith
        if (req.url.endsWith("/vote-status")) return { json: { voted: false, votes: 3 } }
        if (req.url.endsWith("/reactions/me")) return { json: { reactions: ["heart"] } }
        if (req.url.endsWith("/vote")) {
            return { json: { voted: true, votes: 4, voter_ip: "203.0.113.7", internal: "secret" } }
        }
        if (req.url.endsWith("/reactions")) {
            return {
                json: {
                    summary: {
                        total_count: 1,
                        reactions: [{ reaction_type: "heart", count: 1, users: ["203.0.113.7"] }],
                        user_reactions: ["heart"]
                    },
                    debug: "secret"
                }
            }
        }
        return { status: 404, json: [] }
    })
    return { roadmap, fail: value => (failWith = value) }
}

test("GET /api/roadmap/:id/state is rate limited per IP", async () => {
    const roadmap = await startFakeRoadmap(req =>
        req.url.endsWith("/vote-status") ? { json: { voted: false, votes: 1 } } : { json: { reactions: [] } }
    )
    const hub = await startHub({ ROADMAP_URL: roadmap.url })
    try {
        const statuses = []
        for (let i = 0; i < 60; i++) statuses.push((await hub.request("/api/roadmap/1/state")).status)

        assert.ok(
            statuses.slice(0, 10).every(status => status === 200),
            statuses.join(",")
        )
        assert.ok(statuses.includes(429), "no request was limited")
        assert.ok(roadmap.calls.length <= 60, `${roadmap.calls.length} upstream calls for 60 requests`)
    } finally {
        await hub.stop()
        await roadmap.stop()
    }
})

test("vote and reaction responses only relay the expected fields", async () => {
    const { roadmap: started, fail } = fakeShipShipShip()
    const roadmap = await started
    const hub = await startHub({ ROADMAP_URL: roadmap.url })
    try {
        const vote = await hub.request("/api/roadmap/1/vote", { method: "POST" })
        assert.equal(vote.status, 200)
        assert.deepEqual(await vote.json(), { voted: true, votes: 4 })

        const reaction = await hub.request("/api/roadmap/1/reactions", {
            method: "POST",
            body: JSON.stringify({ reaction_type: "heart" })
        })
        assert.equal(reaction.status, 200)
        assert.deepEqual(await reaction.json(), {
            summary: {
                total_count: 1,
                reactions: [{ reaction_type: "heart", count: 1 }],
                user_reactions: ["heart"]
            }
        })

        // Upstream errors are not relayed as is.
        fail({ status: 500, json: { error: "pq: connection refused at 10.0.0.5:5432", stack: "..." } })
        await new Promise(resolve => setTimeout(resolve, 2100))
        const failed = await hub.request("/api/roadmap/2/vote", { method: "POST" })
        assert.equal(failed.status, 502)
        const body = await failed.json()
        assert.deepEqual(Object.keys(body), ["error"])
        assert.doesNotMatch(body.error, /10\.0\.0\.5|pq:/)
    } finally {
        await hub.stop()
        await roadmap.stop()
    }
})
