// Service management. Each service is addressed by a stable id (UUID)
// instead of its position in the list: an edit or a deletion
// always targets the right service, even if the list changed
// in the meantime. Every write goes through withConfigLock.

import { Router } from "express"
import { randomUUID } from "node:crypto"
import { withConfigLock, readConfigWithIds, writeConfig } from "../lib/config-store.js"
import { requireAdmin, requireSameOrigin } from "../lib/middleware.js"
import { ensureKumaAssociation, removeManagedMonitor, isManagedMonitor } from "../lib/kuma.js"
import { kumaSettings } from "../lib/uptime-kuma.js"

// Validate an http(s) URL and return its normalized form (URL.href).
// Storing the normalized form ensures that no raw special character
// (quotes, angle brackets...) reaches config.json.
function normalizeHttpUrl(value) {
    try {
        const url = new URL(value)
        return ["http:", "https:"].includes(url.protocol) ? url.href : null
    } catch {
        return null
    }
}

// Service format validation
function validateService(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return null
    }

    const { name, desc, href, icon } = body

    if (
        typeof name !== "string" ||
        !name.trim() ||
        name.length > 100 ||
        typeof desc !== "string" ||
        desc.length > 500 ||
        typeof href !== "string" ||
        !href.trim() ||
        href.length > 2048 ||
        typeof icon !== "string" ||
        !icon.trim() ||
        icon.length > 2048
    ) {
        return null
    }

    const serviceUrl = normalizeHttpUrl(href.trim())
    const iconUrl = normalizeHttpUrl(icon.trim())

    if (!serviceUrl || !iconUrl) return null

    const uptimeKuma = body.uptimeKuma

    if (
        uptimeKuma !== undefined &&
        (!uptimeKuma ||
            typeof uptimeKuma !== "object" ||
            Array.isArray(uptimeKuma) ||
            typeof uptimeKuma.enabled !== "boolean")
    ) {
        return null
    }

    return {
        name: name.trim(),
        desc: desc.trim(),
        href: serviceUrl,
        icon: iconUrl,
        uptimeKuma: {
            enabled: uptimeKuma?.enabled === true,
            monitorId: null,
            managedByHub: false
        }
    }
}

class HttpError extends Error {
    constructor(status, message) {
        super(message)
        this.status = status
    }
}

function findServiceIndex(config, id) {
    const index = config.services.findIndex(service => service.id === id)
    if (index === -1) {
        throw new HttpError(404, "Service not found")
    }
    return index
}

function sendError(res, error, fallback, extra = {}) {
    if (error instanceof HttpError) {
        return res.status(error.status).json({ error: error.message })
    }

    // Uptime Kuma errors carry messages written for the administrator.
    // System errors (file paths, errno codes) stay in the server logs.
    console.error(`${fallback}:`, error)
    const systemError = error?.syscall !== undefined || error?.errno !== undefined
    res.status(500).json({ error: (!systemError && error?.message) || fallback, ...extra })
}

export function servicesRouter() {
    const router = Router()
    const writeGuards = [requireSameOrigin, requireAdmin]

    // Public read of the services
    router.get("/api/services", async (req, res) => {
        try {
            const config = await withConfigLock(readConfigWithIds)
            res.json(config.services)
        } catch (error) {
            console.error("Failed to read services:", error)
            res.status(500).json({ error: "Unable to load services" })
        }
    })

    // IMPORTANT: this route must come before /api/services/:id
    // Reorder: "order" is the full list of ids.
    router.put("/api/services/reorder", ...writeGuards, async (req, res) => {
        try {
            const services = await withConfigLock(async () => {
                const config = await readConfigWithIds()
                const order = req.body?.order
                const byId = new Map(config.services.map(service => [service.id, service]))

                if (
                    !Array.isArray(order) ||
                    order.length !== config.services.length ||
                    new Set(order).size !== order.length ||
                    !order.every(id => byId.has(id))
                ) {
                    throw new HttpError(400, "Invalid service order")
                }

                config.services = order.map(id => byId.get(id))
                await writeConfig(config)
                return config.services
            })

            res.json({ success: true, services })
        } catch (error) {
            sendError(res, error, "Unable to reorder services")
        }
    })

    // Add a service
    router.post("/api/services", ...writeGuards, async (req, res) => {
        const service = validateService(req.body)

        if (!service) {
            return res.status(400).json({ error: "Invalid service data" })
        }

        let createdMonitorId = null

        try {
            await withConfigLock(async () => {
                const config = await readConfigWithIds()

                service.id = randomUUID()
                service.uptimeKuma = kumaSettings.enabled
                    ? await ensureKumaAssociation(service)
                    : { enabled: false, monitorId: null, managedByHub: false }

                if (service.uptimeKuma.managedByHub) {
                    createdMonitorId = service.uptimeKuma.monitorId
                }

                config.services.push(service)

                try {
                    await writeConfig(config)
                } catch (error) {
                    if (createdMonitorId !== null) {
                        console.error(`Monitor Kuma ${createdMonitorId} created but Hub config save failed.`)
                    }
                    throw error
                }
            })

            res.status(201).json({ success: true, service })
        } catch (error) {
            sendError(res, error, "Unable to add service", {
                monitorCreated: createdMonitorId !== null,
                monitorId: createdMonitorId
            })
        }
    })

    // Edit a service
    router.put("/api/services/:id", ...writeGuards, async (req, res) => {
        const service = validateService(req.body)

        if (!service) {
            return res.status(400).json({ error: "Invalid service data" })
        }

        let createdMonitorId = null

        try {
            await withConfigLock(async () => {
                const config = await readConfigWithIds()
                const index = findServiceIndex(config, req.params.id)

                const existingKuma = config.services[index].uptimeKuma || {}

                service.id = req.params.id
                service.uptimeKuma = {
                    ...service.uptimeKuma,
                    monitorId: existingKuma.monitorId ?? null,
                    managedByHub: existingKuma.managedByHub === true
                }

                if (!kumaSettings.enabled) {
                    // Integration disabled: keep the stored association as it is.
                    service.uptimeKuma = {
                        enabled: existingKuma.enabled === true,
                        monitorId: existingKuma.monitorId ?? null,
                        managedByHub: existingKuma.managedByHub === true
                    }
                } else if (existingKuma.enabled === true && service.uptimeKuma.enabled !== true) {
                    // Monitoring turned off
                    if (isManagedMonitor(existingKuma)) {
                        await removeManagedMonitor(existingKuma.monitorId)
                        service.uptimeKuma.monitorId = null
                        service.uptimeKuma.managedByHub = false
                    }
                } else {
                    service.uptimeKuma = await ensureKumaAssociation(service)

                    if (
                        service.uptimeKuma.managedByHub &&
                        service.uptimeKuma.monitorId !== existingKuma.monitorId
                    ) {
                        createdMonitorId = service.uptimeKuma.monitorId
                    }
                }

                config.services[index] = service

                try {
                    await writeConfig(config)
                } catch (error) {
                    if (createdMonitorId !== null) {
                        console.error(`Monitor Kuma ${createdMonitorId} created but Hub config save failed.`)
                    }
                    throw error
                }
            })

            res.json({ success: true, service })
        } catch (error) {
            sendError(res, error, "Unable to update service", {
                monitorCreated: createdMonitorId !== null,
                monitorId: createdMonitorId
            })
        }
    })

    // Delete a service and its Uptime Kuma monitor if the Hub manages it
    router.delete("/api/services/:id", ...writeGuards, async (req, res) => {
        try {
            await withConfigLock(async () => {
                const config = await readConfigWithIds()
                const index = findServiceIndex(config, req.params.id)
                const kuma = config.services[index].uptimeKuma

                // Only delete monitors created by the Hub
                if (isManagedMonitor(kuma)) {
                    if (kumaSettings.enabled) {
                        await removeManagedMonitor(kuma.monitorId)
                    } else {
                        console.warn(
                            `Uptime Kuma disabled: monitor ${kuma.monitorId} was not deleted, remove it by hand.`
                        )
                    }
                }

                config.services.splice(index, 1)
                await writeConfig(config)
            })

            res.json({ success: true })
        } catch (error) {
            sendError(res, error, "Unable to delete service")
        }
    })

    return router
}
