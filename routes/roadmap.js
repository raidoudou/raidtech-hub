// Raidtech Roadmap: public proxy to ShipShipShip (reads, votes, reactions).
// The IP address sent to ShipShipShip is req.ip, computed by Express from
// the TRUST_PROXY setting: the browser never supplies it.

import { Router } from "express"
import { settings } from "../lib/settings.js"

const ROADMAP_CACHE_TTL = 60 * 1000
const ROADMAP_TIMEOUT = 8000
const ROADMAP_RETRY_DELAY = 30 * 1000
const ROADMAP_RATE_WINDOW = 60 * 1000

const ALLOWED_REACTIONS = new Set([
    "thumbs_up",
    "heart",
    "fire",
    "party",
    "eyes",
    "lightbulb",
    "thinking",
    "thumbs_down"
])

function validRoadmapEventId(id) {
    return /^\d+$/.test(String(id || ""))
}

function publicEvent(event) {
    return {
        id: event.id,
        title: event.title,
        slug: event.slug,
        status: event.status,
        date: event.date,
        votes: event.votes,
        tags: Array.isArray(event.tags)
            ? event.tags.map(tag => ({ id: tag.id, name: tag.name, color: tag.color }))
            : [],
        media: event.media,
        content: event.content,
        created_at: event.created_at,
        updated_at: event.updated_at,
        has_public_url: event.has_public_url,
        reaction_summary: event.reaction_summary
            ? {
                  total_count: event.reaction_summary.total_count,
                  reactions: Array.isArray(event.reaction_summary.reactions)
                      ? event.reaction_summary.reactions.map(reaction => ({
                            reaction_type: reaction.reaction_type,
                            count: reaction.count
                        }))
                      : []
              }
            : null
    }
}

// Only the fields the front-end uses are relayed from ShipShipShip.
function publicVoteResult(data) {
    return {
        voted: data?.voted === true,
        votes: Number.isFinite(Number(data?.votes)) ? Number(data.votes) : null
    }
}

function publicReactionResult(data) {
    const summary = data?.summary
    if (!summary || !Array.isArray(summary.reactions)) return {}

    return {
        summary: {
            total_count: Number(summary.total_count) || 0,
            reactions: summary.reactions
                .filter(reaction => ALLOWED_REACTIONS.has(reaction?.reaction_type))
                .map(reaction => ({
                    reaction_type: reaction.reaction_type,
                    count: Number(reaction.count) || 0
                })),
            user_reactions: Array.isArray(summary.user_reactions)
                ? summary.user_reactions.filter(type => ALLOWED_REACTIONS.has(type))
                : []
        }
    }
}

// Upstream errors: a known status with our own message, never the
// upstream body. Anything else is reported as unavailable.
const UPSTREAM_ERRORS = {
    400: "Action refusée par la Roadmap.",
    404: "Événement introuvable.",
    409: "Action déjà enregistrée.",
    429: "Trop d'actions. Réessayez dans une minute."
}

function sendUpstreamError(res, status, unavailableMessage) {
    if (UPSTREAM_ERRORS[status]) {
        return res.status(status).json({ error: UPSTREAM_ERRORS[status] })
    }
    return res.status(502).json({ error: unavailableMessage })
}

export function roadmapRouter() {
    const router = Router()
    const roadmapOrigin = settings.roadmap.baseUrl.origin
    const apiBase = new URL("/api", settings.roadmap.baseUrl).href

    let cache = null
    let cacheExpiresAt = 0
    let retryAfter = 0

    function cachedResponse(stale) {
        return { events: cache.events, updatedAt: cache.updatedAt, stale, origin: roadmapOrigin }
    }

    function unavailable(res) {
        return res.status(502).json({
            error: "Roadmap temporarily unavailable",
            events: [],
            stale: true,
            origin: roadmapOrigin
        })
    }

    router.get("/api/roadmap", async (req, res) => {
        if (cache && Date.now() < cacheExpiresAt) {
            return res.json(cachedResponse(false))
        }

        if (Date.now() < retryAfter) {
            return cache ? res.json(cachedResponse(true)) : unavailable(res)
        }

        try {
            const response = await fetch(`${apiBase}/events`, {
                headers: { Accept: "application/json" },
                signal: AbortSignal.timeout(ROADMAP_TIMEOUT)
            })

            if (!response.ok) {
                throw new Error(`Roadmap API returned HTTP ${response.status}`)
            }

            const payload = await response.json()

            if (!Array.isArray(payload)) {
                throw new Error("Invalid Roadmap API response")
            }

            cache = {
                events: payload.filter(event => event && event.is_public === true).map(publicEvent),
                updatedAt: new Date().toISOString()
            }
            cacheExpiresAt = Date.now() + ROADMAP_CACHE_TTL
            retryAfter = 0

            return res.json(cachedResponse(false))
        } catch (error) {
            console.error("Roadmap API unavailable:", error.message)
            retryAfter = Date.now() + ROADMAP_RETRY_DELAY

            return cache ? res.json(cachedResponse(true)) : unavailable(res)
        }
    })

    async function fetchRoadmapAPI(req, endpoint, options = {}) {
        const hasBody = options.body !== undefined
        const upstream = await fetch(`${apiBase}${endpoint}`, {
            method: options.method || "GET",
            headers: {
                Accept: "application/json",
                "X-Forwarded-For": req.ip,
                ...(hasBody ? { "Content-Type": "application/json" } : {})
            },
            ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
            signal: AbortSignal.timeout(ROADMAP_TIMEOUT)
        })

        const raw = await upstream.text()
        let data = {}
        if (raw) {
            try {
                data = JSON.parse(raw)
            } catch {
                throw new Error("Réponse JSON invalide de ShipShipShip")
            }
        }
        return { status: upstream.status, data }
    }

    // Abuse protection for public interactions
    const actionLimits = new Map()

    function writeProtection({ maxActions, cooldown }) {
        return (req, res, next) => {
            const expectedOrigin = settings.publicOrigin || `${req.protocol}://${req.get("host")}`

            if (req.get("Origin") !== expectedOrigin) {
                return res.status(403).json({ error: "Origine de requête non autorisée" })
            }

            const ip = req.ip

            if (!ip) {
                return res.status(403).json({ error: "Identification du client impossible" })
            }

            const now = Date.now()
            const key = `${ip}:${req.path.includes("/reactions") ? "reactions" : "votes"}`

            let limit = actionLimits.get(key)

            if (!limit || now - limit.windowStart >= ROADMAP_RATE_WINDOW) {
                limit = { windowStart: now, lastAction: 0, count: 0 }
            }

            const elapsed = now - limit.lastAction

            if (limit.lastAction && elapsed < cooldown) {
                return res.status(429).json({
                    error: "Merci d'attendre avant de recommencer.",
                    retryAfter: Math.ceil((cooldown - elapsed) / 1000)
                })
            }

            if (limit.count >= maxActions) {
                return res.status(429).json({
                    error: "Trop d'actions. Réessayez dans une minute.",
                    retryAfter: Math.ceil((ROADMAP_RATE_WINDOW - (now - limit.windowStart)) / 1000)
                })
            }

            limit.count++
            limit.lastAction = now
            actionLimits.set(key, limit)

            if (actionLimits.size > 5000) {
                for (const [storedKey, value] of actionLimits) {
                    if (now - value.windowStart >= ROADMAP_RATE_WINDOW) {
                        actionLimits.delete(storedKey)
                    }
                }
            }

            next()
        }
    }

    function invalidId(res) {
        return res.status(400).json({ error: "Identifiant d'événement invalide" })
    }

    // Each state read makes two ShipShipShip requests: limit them per IP.
    // The front-end reads the state once per opened event.
    const STATE_MAX_READS = 30
    const stateReads = new Map()

    function stateReadLimit(req, res, next) {
        const now = Date.now()
        let entry = stateReads.get(req.ip)

        if (!entry || now - entry.windowStart >= ROADMAP_RATE_WINDOW) {
            entry = { windowStart: now, count: 0 }
            stateReads.set(req.ip, entry)
        }

        if (entry.count >= STATE_MAX_READS) {
            const retryAfter = Math.ceil((ROADMAP_RATE_WINDOW - (now - entry.windowStart)) / 1000)
            res.set("Retry-After", String(retryAfter))
            return res.status(429).json({ error: "Trop de requêtes. Réessayez dans une minute.", retryAfter })
        }

        entry.count++

        if (stateReads.size > 5000) {
            for (const [ip, value] of stateReads) {
                if (now - value.windowStart >= ROADMAP_RATE_WINDOW) stateReads.delete(ip)
            }
        }

        next()
    }

    router.get("/api/roadmap/:id/state", stateReadLimit, async (req, res) => {
        if (!validRoadmapEventId(req.params.id)) return invalidId(res)

        try {
            const id = encodeURIComponent(req.params.id)
            const [vote, reactions] = await Promise.all([
                fetchRoadmapAPI(req, `/events/${id}/vote-status`),
                fetchRoadmapAPI(req, `/events/${id}/reactions/me`)
            ])

            if (
                vote.status < 200 ||
                vote.status >= 300 ||
                reactions.status < 200 ||
                reactions.status >= 300
            ) {
                return res.status(502).json({ error: "Impossible de récupérer votre état Roadmap" })
            }

            return res.json({
                voted: vote.data?.voted === true,
                votes: Number.isFinite(Number(vote.data?.votes)) ? Number(vote.data.votes) : null,
                reactions: Array.isArray(reactions.data?.reactions) ? reactions.data.reactions : []
            })
        } catch (error) {
            console.error("Roadmap state unavailable:", error.message)
            return res.status(502).json({ error: "État Roadmap temporairement indisponible" })
        }
    })

    router.post(
        "/api/roadmap/:id/vote",
        writeProtection({ maxActions: 3, cooldown: 2000 }),
        async (req, res) => {
            if (!validRoadmapEventId(req.params.id)) return invalidId(res)

            try {
                const id = encodeURIComponent(req.params.id)
                const result = await fetchRoadmapAPI(req, `/events/${id}/vote`, { method: "POST" })
                if (result.status < 200 || result.status >= 300) {
                    return sendUpstreamError(res, result.status, "Vote temporairement indisponible")
                }
                cacheExpiresAt = 0
                return res.json(publicVoteResult(result.data))
            } catch (error) {
                console.error("Roadmap vote unavailable:", error.message)
                return res.status(502).json({ error: "Vote temporairement indisponible" })
            }
        }
    )

    router.post(
        "/api/roadmap/:id/reactions",
        writeProtection({ maxActions: 20, cooldown: 500 }),
        async (req, res) => {
            if (!validRoadmapEventId(req.params.id)) return invalidId(res)

            const reactionType = req.body?.reaction_type
            if (typeof reactionType !== "string" || !ALLOWED_REACTIONS.has(reactionType)) {
                return res.status(400).json({ error: "Type de réaction invalide" })
            }

            try {
                const id = encodeURIComponent(req.params.id)
                const result = await fetchRoadmapAPI(req, `/events/${id}/reactions`, {
                    method: "POST",
                    body: { reaction_type: reactionType }
                })
                if (result.status < 200 || result.status >= 300) {
                    return sendUpstreamError(res, result.status, "Réaction temporairement indisponible")
                }
                cacheExpiresAt = 0
                return res.json(publicReactionResult(result.data))
            } catch (error) {
                console.error("Roadmap reaction unavailable:", error.message)
                return res.status(502).json({ error: "Réaction temporairement indisponible" })
            }
        }
    )

    return router
}
