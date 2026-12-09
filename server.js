
import express from "express"
import path from "node:path"
import fs from "node:fs/promises"
import session from "express-session"
import * as oidc from "openid-client"
import { randomUUID } from "node:crypto"
import {
    connectUptimeKuma,
    disconnectUptimeKuma,
    addUptimeKumaMonitor,
    updateUptimeKumaMonitor,
    deleteUptimeKumaMonitor,
    addMonitorToRaidtechStatusPage,
    updateMonitorOnRaidtechStatusPage,
    removeMonitorFromRaidtechStatusPage
} from "./uptime-kuma.js"

const app = express()
const PORT = 4173

const DIST_DIR = "/app/dist"
const CONFIG_FILE = "/app/dist/config/config.json"
const ADMIN_GROUP = "Raidtech Hub Admins"
// Connexion Uptime Kuma
let kumaConnection = null
let kumaConnectionPromise = null

async function getUptimeKuma() {
    if (kumaConnection) {
        return kumaConnection
    }

    if (kumaConnectionPromise) {
        return kumaConnectionPromise
    }

    kumaConnectionPromise = (async () => {
        try {
            const connection = await connectUptimeKuma()
            kumaConnection = connection

            connection.socket.on("disconnect", () => {
                kumaConnection = null
                console.warn("Uptime Kuma disconnected")
            })

            console.log(
                `Uptime Kuma connected: ${Object.keys(connection.monitors).length} monitors`
            )

            return connection
        } finally {
            kumaConnectionPromise = null
        }
    })()

    return kumaConnectionPromise
}


// Association ou création sécurisée d'un monitor Uptime Kuma
async function ensureKumaAssociation(service) {
    if (service.uptimeKuma?.enabled !== true) {
        return {
            enabled: false,
            monitorId: service.uptimeKuma?.monitorId ?? null,
            managedByHoney: service.uptimeKuma?.managedByHoney === true
        }
    }

    const connection = await getUptimeKuma()
    const parentGroup = connection.monitors[7]

    if (!parentGroup || parentGroup.type !== "group") {
        throw new Error("Groupe Raidtech Web Services introuvable dans Uptime Kuma.")
    }

    const existingId = service.uptimeKuma?.monitorId ?? null

    if (existingId !== null) {
        const existingMonitor = connection.monitors[existingId]

        if (!existingMonitor) {
            throw new Error(`Le monitor Uptime Kuma associé (ID ${existingId}) est introuvable.`)
        }

        if (existingMonitor.type !== "http") {
            throw new Error("Le monitor associé n'est pas un monitor HTTP.")
        }

        const urlChanged =
            normalizeMonitorUrl(existingMonitor.url) !==
            normalizeMonitorUrl(service.href)

        const nameChanged = existingMonitor.name !== service.name

        if (urlChanged || nameChanged) {
            await updateUptimeKumaMonitor(connection, existingId, {
                name: service.name,
                url: service.href
            })

            await updateMonitorOnRaidtechStatusPage(connection, existingId)
        }

        return {
            enabled: true,
            monitorId: existingId,
            managedByHoney: service.uptimeKuma?.managedByHoney === true
        }
    }

    const match = await findExistingKumaMonitor(service.href)

    if (match.status === "multiple_matches") {
        throw new Error("Plusieurs monitors utilisent déjà cette URL dans Uptime Kuma.")
    }

    if (match.status === "invalid_url") {
        throw new Error("URL invalide pour la surveillance Uptime Kuma.")
    }

    if (match.status === "found") {
        return {
            enabled: true,
            monitorId: match.monitor.id,
            managedByHoney: false
        }
    }

    // Création du monitor par Honey
    const created = await addUptimeKumaMonitor(connection, {
        name: service.name,
        url: service.href
    })

    // Ajout à la Status Page Raidtech
    try {
        await addMonitorToRaidtechStatusPage(connection, created.monitorId)
    } catch (error) {
        console.error("Status Page synchronization failed:", error.message)

        // Nettoyage en cas d'échec de synchronisation
        try {
            await removeMonitorFromRaidtechStatusPage(connection, created.monitorId)
        } catch (cleanupError) {
            console.error("Status Page cleanup failed:", cleanupError.message)
        }

        try {
            await deleteUptimeKumaMonitor(connection, created.monitorId)
        } catch (cleanupError) {
            console.error("Monitor cleanup failed:", cleanupError.message)
        }

        throw new Error(
            `Monitor créé, mais impossible de synchroniser la Status Page : ${error.message}`
        )
    }

    return {
        enabled: true,
        monitorId: created.monitorId,
        managedByHoney: true
    }
}

// Normalisation des URL pour comparer les monitors
function normalizeMonitorUrl(value) {
    try {
        const url = new URL(value)

        if (!["http:", "https:"].includes(url.protocol)) {
            return null
        }

        url.hash = ""
        url.search = ""

        return url.toString().replace(/\/+$/, "")
    } catch {
        return null
    }
}

// Recherche d'un monitor Kuma correspondant à un service
async function findExistingKumaMonitor(serviceUrl) {
    const targetUrl = normalizeMonitorUrl(serviceUrl)

    if (!targetUrl) {
        return {
            status: "invalid_url",
            monitor: null
        }
    }

    const connection = await getUptimeKuma()

    const matches = Object.values(connection.monitors).filter(monitor => {
        if (monitor.type !== "http" || !monitor.url) {
            return false
        }

        return normalizeMonitorUrl(monitor.url) === targetUrl
    })

    if (matches.length === 0) {
        return {
            status: "not_found",
            monitor: null
        }
    }

    if (matches.length > 1) {
        return {
            status: "multiple_matches",
            monitor: null,
            count: matches.length
        }
    }

    return {
        status: "found",
        monitor: {
            id: matches[0].id,
            name: matches[0].name,
            url: matches[0].url,
            type: matches[0].type
        }
    }
}

const {
    OIDC_ISSUER,
    OIDC_CLIENT_ID,
    OIDC_CLIENT_SECRET,
    OIDC_REDIRECT_URI,
    SESSION_SECRET
} = process.env

if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET || !SESSION_SECRET || !OIDC_REDIRECT_URI) {
    throw new Error("Missing required OIDC or session environment variables")
}

const redirectUri = new URL(OIDC_REDIRECT_URI)

app.disable("x-powered-by")
app.set("trust proxy", 1)

app.use(session({
    name: "raidtech.hub.sid",
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        maxAge: 8 * 60 * 60 * 1000
    }
}))

app.use(express.json({ limit: "32kb" }))

// Initialisation OIDC
// La découverte ne bloque plus le démarrage : si Authentik n'est pas encore
// prêt (redémarrage du serveur, coupure), Honey démarre quand même et
// réessaie en arrière-plan. La connexion renvoie 503 en attendant.
let oidcConfig = null
let oidcDiscovery = null

function getOidcConfig() {
    if (oidcConfig) return Promise.resolve(oidcConfig)

    if (!oidcDiscovery) {
        oidcDiscovery = oidc.discovery(
            new URL(OIDC_ISSUER),
            OIDC_CLIENT_ID,
            OIDC_CLIENT_SECRET
        )
            .then(config => {
                oidcConfig = config
                console.log("Authentik OIDC discovery successful")
                return config
            })
            .finally(() => {
                oidcDiscovery = null
            })
    }

    return oidcDiscovery
}

;(async () => {
    for (let attempt = 1; !oidcConfig; attempt++) {
        try {
            await getOidcConfig()
        } catch (error) {
            const delay = Math.min(60_000, 2_000 * 2 ** (attempt - 1))
            console.warn(`Authentik OIDC discovery failed (attempt ${attempt}): ${error.message}. Retrying in ${delay / 1000}s`)
            await new Promise(resolve => setTimeout(resolve, delay))
        }
    }
})()

async function requireOidc(res) {
    try {
        return await getOidcConfig()
    } catch {
        res.status(503).send("Authentication service is starting. Please retry in a moment.")
        return null
    }
}

function saveSession(req) {
    return new Promise((resolve, reject) => {
        req.session.save(error => error ? reject(error) : resolve())
    })
}

function regenerateSession(req) {
    return new Promise((resolve, reject) => {
        req.session.regenerate(error => error ? reject(error) : resolve())
    })
}

// Vérification des droits administrateur à chaque écriture
function requireAdmin(req, res, next) {
    const groups = req.session?.user?.groups

    if (!req.session?.user || !Array.isArray(groups) || !groups.includes(ADMIN_GROUP)) {
        return res.status(403).json({ error: "Administrator access required" })
    }

    next()
}

// Protection CSRF : les écritures doivent provenir de la même origine
function requireSameOrigin(req, res, next) {
    const origin = req.get("origin")
    const expectedOrigin = `${req.protocol}://${req.get("host")}`

    if (!origin || origin !== expectedOrigin) {
        return res.status(403).json({ error: "Invalid request origin" })
    }

    next()
}

// Lecture de la configuration
async function readConfig() {
    const raw = await fs.readFile(CONFIG_FILE, "utf8")
    return JSON.parse(raw)
}

// Écriture atomique de la configuration
async function writeConfig(config) {
    const currentStat = await fs.stat(CONFIG_FILE)
    const tempFile = `${CONFIG_FILE}.${randomUUID()}.tmp`

    try {
        await fs.writeFile(
            tempFile,
            JSON.stringify(config, null, 2) + "\n",
            { mode: currentStat.mode & 0o777 }
        )

        await fs.rename(tempFile, CONFIG_FILE)
    } catch (error) {
        await fs.rm(tempFile, { force: true }).catch(() => {})
        throw error
    }
}

// Validation du format des services
function validateService(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
        return null
    }

    const { name, desc, href, icon } = body

    if (
        typeof name !== "string" || !name.trim() || name.length > 100 ||
        typeof desc !== "string" || desc.length > 500 ||
        typeof href !== "string" || !href.trim() || href.length > 2048 ||
        typeof icon !== "string" || !icon.trim() || icon.length > 2048
    ) {
        return null
    }

    try {
        const serviceUrl = new URL(href)
        const iconUrl = new URL(icon)

        if (!["http:", "https:"].includes(serviceUrl.protocol)) return null
        if (!["http:", "https:"].includes(iconUrl.protocol)) return null
    } catch {
        return null
    }

    const uptimeKuma = body.uptimeKuma

    if (
        uptimeKuma !== undefined &&
        (
            !uptimeKuma ||
            typeof uptimeKuma !== "object" ||
            Array.isArray(uptimeKuma) ||
            typeof uptimeKuma.enabled !== "boolean"
        )
    ) {
        return null
    }

    return {
        name: name.trim(),
        desc: desc.trim(),
        href: href.trim(),
        icon: icon.trim(),
        uptimeKuma: {
            enabled: uptimeKuma?.enabled === true,
            monitorId: null,
            managedByHoney: false
        }
    }
}

// Santé du serveur
app.get("/api/health", (req, res) => {
    res.json({ status: "ok" })
})

// Connexion Authentik
app.get("/auth/login", async (req, res, next) => {
    try {
        const oidcConfig = await requireOidc(res)
        if (!oidcConfig) return

        const state = oidc.randomState()
        const nonce = oidc.randomNonce()
        const codeVerifier = oidc.randomPKCECodeVerifier()
        const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier)

        req.session.oidc = { state, nonce, codeVerifier }
        await saveSession(req)

        const authorizationUrl = oidc.buildAuthorizationUrl(oidcConfig, {
            redirect_uri: redirectUri.href,
            response_type: "code",
            scope: "openid profile email",
            state,
            nonce,
            code_challenge: codeChallenge,
            code_challenge_method: "S256"
        })

        res.redirect(authorizationUrl.href)
    } catch (error) {
        next(error)
    }
})

// Retour Authentik
app.get("/auth/callback", async (req, res, next) => {
    try {
        const pending = req.session.oidc

        if (!pending?.state || !pending?.nonce || !pending?.codeVerifier) {
            return res.status(400).send("OIDC session missing. Please restart login.")
        }

        const oidcConfig = await requireOidc(res)
        if (!oidcConfig) return

        const currentUrl = new URL(req.originalUrl, redirectUri)

        const tokens = await oidc.authorizationCodeGrant(
            oidcConfig,
            currentUrl,
            {
                expectedState: pending.state,
                expectedNonce: pending.nonce,
                pkceCodeVerifier: pending.codeVerifier
            }
        )

        const idTokenClaims = tokens.claims()

        if (!idTokenClaims?.sub) {
            return res.status(401).send("Invalid identity token")
        }

        const userInfo = await oidc.fetchUserInfo(
            oidcConfig,
            tokens.access_token,
            idTokenClaims.sub
        )

        await regenerateSession(req)

        const groups = Array.isArray(userInfo.groups)
            ? userInfo.groups
            : Array.isArray(idTokenClaims.groups)
                ? idTokenClaims.groups
                : []

        req.session.user = {
            sub: idTokenClaims.sub,
            username: userInfo.preferred_username || idTokenClaims.preferred_username || null,
            name: userInfo.name || idTokenClaims.name || null,
            email: userInfo.email || idTokenClaims.email || null,
            groups
        }

        req.session.isAdmin = groups.includes(ADMIN_GROUP)

        await saveSession(req)

        console.log("OIDC login successful")
        res.redirect("/")
    } catch (error) {
        console.error("OIDC callback failed:", error.message)
        res.status(401).send("Authentik login failed. Check server logs.")
    }
})

// Informations de session
app.get("/api/auth/me", (req, res) => {
    if (!req.session.user) {
        return res.json({ authenticated: false, isAdmin: false })
    }

    res.json({
        authenticated: true,
        user: req.session.user,
        isAdmin: req.session.isAdmin === true,
        groupClaimPresent: req.session.user.groups.length > 0
    })
})

// Déconnexion locale
app.get("/auth/logout", (req, res, next) => {
    req.session.destroy(error => {
        if (error) return next(error)

        res.clearCookie("raidtech.hub.sid", {
            httpOnly: true,
            secure: true,
            sameSite: "lax"
        })

        res.redirect("/")
    })
})

// Diagnostic Uptime Kuma (administrateurs uniquement)
app.get("/api/uptime-kuma/status", requireAdmin, async (req, res) => {
    try {
        const connection = await getUptimeKuma()
        const monitors = Object.values(connection.monitors)

        res.json({
            connected: true,
            count: monitors.length,
            monitors: monitors.map(monitor => ({
                id: monitor.id,
                name: monitor.name,
                url: monitor.url,
                type: monitor.type
            }))
        })
    } catch (error) {
        console.error("Uptime Kuma status failed:", error.message)

        res.status(503).json({
            connected: false,
            error: "Uptime Kuma unavailable"
        })
    }
})

// Association des monitors Kuma déjà existants
app.post("/api/uptime-kuma/associate-existing", requireSameOrigin, requireAdmin, async (req, res) => {
    try {
        const config = await readConfig()
        const services = config.services || []

        const associations = []
        const conflicts = []

        for (const service of services) {
            const match = await findExistingKumaMonitor(service.href)

            if (match.status === "multiple_matches") {
                conflicts.push({
                    service: service.name,
                    reason: "multiple_matches"
                })
                continue
            }

            if (match.status !== "found") {
                continue
            }

            const existingId = service.uptimeKuma?.monitorId

            if (existingId != null && existingId !== match.monitor.id) {
                conflicts.push({
                    service: service.name,
                    reason: "existing_association_conflict"
                })
                continue
            }

            associations.push({
                service,
                monitor: match.monitor
            })
        }

        if (conflicts.length > 0) {
            return res.status(409).json({
                success: false,
                error: "Association conflicts detected",
                conflicts
            })
        }

        for (const association of associations) {
            association.service.uptimeKuma = {
                enabled: true,
                monitorId: association.monitor.id,
                managedByHoney: false
            }
        }

        if (associations.length > 0) {
            await writeConfig(config)
        }

        res.json({
            success: true,
            associated: associations.length,
            services: associations.map(item => ({
                name: item.service.name,
                monitorId: item.monitor.id,
                monitorName: item.monitor.name
            }))
        })
    } catch (error) {
        console.error("Kuma association failed:", error.message)

        res.status(503).json({
            success: false,
            error: "Unable to associate existing monitors"
        })
    }
})

// Diagnostic des correspondances Honey / Uptime Kuma
app.get("/api/uptime-kuma/matches", requireAdmin, async (req, res) => {
    try {
        const config = await readConfig()
        const services = config.services || []

        const results = []

        for (const service of services) {
            const match = await findExistingKumaMonitor(service.href)

            results.push({
                service: service.name,
                url: service.href,
                status: match.status,
                monitor: match.monitor,
                count: match.count || 0
            })
        }

        res.json({
            total: results.length,
            matches: results.filter(item => item.status === "found").length,
            notFound: results.filter(item => item.status === "not_found").length,
            conflicts: results.filter(item => item.status === "multiple_matches").length,
            services: results
        })
    } catch (error) {
        console.error("Uptime Kuma matching failed:", error.message)

        res.status(503).json({
            error: "Unable to compare services with Uptime Kuma"
        })
    }
})

// Lecture publique des services
app.get("/api/services", async (req, res) => {
    try {
        const config = await readConfig()
        res.json(config.services || [])
    } catch (error) {
        console.error("Failed to read services:", error)
        res.status(500).json({ error: "Unable to load services" })
    }
})

// IMPORTANT : cette route doit précéder /api/services/:index
// Réorganisation des services par permutation des index existants
app.put("/api/services/reorder", requireSameOrigin, requireAdmin, async (req, res) => {
    try {
        const config = await readConfig()
        const services = config.services || []
        const order = req.body?.order

        if (
            !Array.isArray(order) ||
            order.length !== services.length ||
            !order.every(Number.isInteger) ||
            new Set(order).size !== services.length ||
            order.some(index => index < 0 || index >= services.length)
        ) {
            return res.status(400).json({ error: "Invalid service order" })
        }

        config.services = order.map(index => services[index])
        await writeConfig(config)

        res.json({ success: true, services: config.services })
    } catch (error) {
        console.error("Failed to reorder services:", error)
        res.status(500).json({ error: "Unable to reorder services" })
    }
})

// Ajouter un service
app.post("/api/services", requireSameOrigin, requireAdmin, async (req, res) => {
    let createdMonitorId = null

    try {
        const service = validateService(req.body)

        if (!service) {
            return res.status(400).json({ error: "Invalid service data" })
        }

        const config = await readConfig()
        config.services = config.services || []

        service.uptimeKuma = await ensureKumaAssociation(service)

        if (service.uptimeKuma.managedByHoney) {
            createdMonitorId = service.uptimeKuma.monitorId
        }

        config.services.push(service)

        try {
            await writeConfig(config)
        } catch (error) {
            if (createdMonitorId !== null) {
                console.error(
                    `Monitor Kuma ${createdMonitorId} created but Honey config save failed.`
                )
            }
            throw error
        }

        res.status(201).json({
            success: true,
            service,
            index: config.services.length - 1
        })
    } catch (error) {
        console.error("Failed to add service:", error)

        res.status(500).json({
            error: error.message || "Unable to add service",
            monitorCreated: createdMonitorId !== null,
            monitorId: createdMonitorId
        })
    }
})

// Modifier un service
app.put("/api/services/:index", requireSameOrigin, requireAdmin, async (req, res) => {
    let createdMonitorId = null

    try {
        const index = Number(req.params.index)
        const service = validateService(req.body)

        if (!Number.isInteger(index) || !service) {
            return res.status(400).json({ error: "Invalid service data or index" })
        }

        const config = await readConfig()
        config.services = config.services || []

        if (index < 0 || index >= config.services.length) {
            return res.status(404).json({ error: "Service not found" })
        }

        const existingService = config.services[index]
        const existingKuma = existingService.uptimeKuma || {}

        service.uptimeKuma = {
            ...service.uptimeKuma,
            monitorId: existingKuma.monitorId ?? null,
            managedByHoney: existingKuma.managedByHoney === true
        }


        // Désactivation de la surveillance
        if (
            existingKuma.enabled === true &&
            service.uptimeKuma.enabled !== true
        ) {
            if (
                existingKuma.managedByHoney === true &&
                existingKuma.monitorId !== null &&
                existingKuma.monitorId !== undefined
            ) {
                const connection = await getUptimeKuma()

                // Retirer d'abord le monitor de la Status Page
                await removeMonitorFromRaidtechStatusPage(
                    connection,
                    existingKuma.monitorId
                )

                try {
                    // Puis supprimer le monitor Uptime Kuma
                    await deleteUptimeKumaMonitor(
                        connection,
                        existingKuma.monitorId
                    )
                } catch (error) {
                    // Restaurer sa présence sur la Status Page si nécessaire
                    try {
                        await addMonitorToRaidtechStatusPage(
                            connection,
                            existingKuma.monitorId
                        )
                    } catch (restoreError) {
                        console.error(
                            "Status Page restoration failed:",
                            restoreError.message
                        )
                    }

                    throw error
                }

                service.uptimeKuma.monitorId = null
                service.uptimeKuma.managedByHoney = false
            }
        } else {


            service.uptimeKuma = await ensureKumaAssociation(service)

            if (
                service.uptimeKuma.managedByHoney &&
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
                console.error(
                    `Monitor Kuma ${createdMonitorId} created but Honey config save failed.`
                )
            }
            throw error
        }

        res.json({ success: true, service })
    } catch (error) {
        console.error("Failed to update service:", error)

        res.status(500).json({
            error: error.message || "Unable to update service",
            monitorCreated: createdMonitorId !== null,
            monitorId: createdMonitorId
        })
    }
})

// Supprimer un service et son monitor Uptime Kuma si Honey le gère
app.delete("/api/services/:index", requireSameOrigin, requireAdmin, async (req, res) => {
    try {
        const index = Number(req.params.index)

        if (!Number.isInteger(index)) {
            return res.status(400).json({ error: "Invalid service index" })
        }

        const config = await readConfig()
        config.services = config.services || []

        if (index < 0 || index >= config.services.length) {
            return res.status(404).json({ error: "Service not found" })
        }

        const service = config.services[index]
        const kuma = service.uptimeKuma || {}


        // Supprimer uniquement les monitors créés par Honey
        if (
            kuma.enabled === true &&
            kuma.managedByHoney === true &&
            kuma.monitorId !== null &&
            kuma.monitorId !== undefined
        ) {
            const connection = await getUptimeKuma()

            // Retirer le monitor de la Status Page
            await removeMonitorFromRaidtechStatusPage(
                connection,
                kuma.monitorId
            )

            try {
                // Supprimer le monitor Uptime Kuma
                await deleteUptimeKumaMonitor(
                    connection,
                    kuma.monitorId
                )
            } catch (error) {
                // Restaurer l'entrée publique en cas d'échec
                try {
                    await addMonitorToRaidtechStatusPage(
                        connection,
                        kuma.monitorId
                    )
                } catch (restoreError) {
                    console.error(
                        "Status Page restoration failed:",
                        restoreError.message
                    )
                }

                throw error
            }
        }


        config.services.splice(index, 1)
        await writeConfig(config)

        res.json({ success: true })
    } catch (error) {
        console.error("Failed to delete service:", error)

        res.status(500).json({
            error: error.message || "Unable to delete service"
        })
    }
})


// Raidtech Roadmap : proxy public vers ShipShipShip
const ROADMAP_API_URL = "https://roadmap.raidtech.xyz/api/events"
const ROADMAP_CACHE_TTL = 60 * 1000
const ROADMAP_TIMEOUT = 8000

let roadmapCache = null
let roadmapCacheExpiresAt = 0
let roadmapRetryAfter = 0

app.get("/api/roadmap", async (req, res) => {
    if (roadmapCache && Date.now() < roadmapCacheExpiresAt) {
        return res.json({
            events: roadmapCache.events,
            updatedAt: roadmapCache.updatedAt,
            stale: false
        })
    }

    if (Date.now() < roadmapRetryAfter) {
        if (roadmapCache) {
            return res.json({
                events: roadmapCache.events,
                updatedAt: roadmapCache.updatedAt,
                stale: true
            })
        }

        return res.status(502).json({
            error: "Roadmap temporarily unavailable",
            events: [],
            stale: true
        })
    }

    try {
        const response = await fetch(ROADMAP_API_URL, {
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

        const events = payload
            .filter(event => event && event.is_public === true)
            .map(event => ({
                id: event.id,
                title: event.title,
                slug: event.slug,
                status: event.status,
                date: event.date,
                votes: event.votes,
                tags: Array.isArray(event.tags)
                    ? event.tags.map(tag => ({
                        id: tag.id,
                        name: tag.name,
                        color: tag.color
                    }))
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
            }))

        roadmapCache = {
            events,
            updatedAt: new Date().toISOString()
        }
        roadmapCacheExpiresAt = Date.now() + ROADMAP_CACHE_TTL
        roadmapRetryAfter = 0

        return res.json({
            events: roadmapCache.events,
            updatedAt: roadmapCache.updatedAt,
            stale: false
        })
    } catch (error) {
        console.error("Roadmap API unavailable:", error.message)
        roadmapRetryAfter = Date.now() + 30 * 1000

        if (roadmapCache) {
            return res.json({
                events: roadmapCache.events,
                updatedAt: roadmapCache.updatedAt,
                stale: true
            })
        }

        return res.status(502).json({
            error: "Roadmap temporarily unavailable",
            events: [],
            stale: true
        })
    }
})


// Raidtech Roadmap : proxy des interactions publiques ShipShipShip
// L'adresse IP est résolue côté serveur par Express, jamais fournie par le navigateur.
const ROADMAP_API_BASE = ROADMAP_API_URL.replace(/\/events\/?$/, "")

async function fetchRoadmapAPI(req, endpoint, options = {}) {
    const hasBody = options.body !== undefined
    const upstream = await fetch(`${ROADMAP_API_BASE}${endpoint}`, {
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
        try { data = JSON.parse(raw) }
        catch { throw new Error("Réponse JSON invalide de ShipShipShip") }
    }
    return { status: upstream.status, data }
}

function validRoadmapEventId(id) {
    return /^\d+$/.test(String(id || ""))
}

// Raidtech Roadmap : protection anti-abus des interactions publiques

const roadmapActionLimits = new Map()

const ROADMAP_RATE_WINDOW = 60 * 1000
const ROADMAP_ALLOWED_ORIGIN = new URL(OIDC_REDIRECT_URI).origin

function roadmapWriteProtection({ maxActions, cooldown }) {
    return (req, res, next) => {
        const origin = req.get("Origin")

        if (!origin || origin !== ROADMAP_ALLOWED_ORIGIN) {
            return res.status(403).json({
                error: "Origine de requête non autorisée"
            })
        }

        const ip = req.ip

        if (!ip) {
            return res.status(403).json({
                error: "Identification du client impossible"
            })
        }

        const now = Date.now()
        const key = `${ip}:${req.path.includes("/reactions") ? "reactions" : "votes"}`

        let limit = roadmapActionLimits.get(key)

        if (!limit || now - limit.windowStart >= ROADMAP_RATE_WINDOW) {
            limit = {
                windowStart: now,
                lastAction: 0,
                count: 0
            }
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
                retryAfter: Math.ceil(
                    (ROADMAP_RATE_WINDOW - (now - limit.windowStart)) / 1000
                )
            })
        }

        limit.count++
        limit.lastAction = now
        roadmapActionLimits.set(key, limit)

        if (roadmapActionLimits.size > 5000) {
            for (const [storedKey, value] of roadmapActionLimits) {
                if (now - value.windowStart >= ROADMAP_RATE_WINDOW) {
                    roadmapActionLimits.delete(storedKey)
                }
            }
        }

        next()
    }
}

app.get("/api/roadmap/:id/state", async (req, res) => {
    if (!validRoadmapEventId(req.params.id)) {
        return res.status(400).json({ error: "Identifiant d'événement invalide" })
    }
    try {
        const id = encodeURIComponent(req.params.id)
        const [vote, reactions] = await Promise.all([
            fetchRoadmapAPI(req, `/events/${id}/vote-status`),
            fetchRoadmapAPI(req, `/events/${id}/reactions/me`)
        ])
        if (vote.status < 200 || vote.status >= 300 ||
            reactions.status < 200 || reactions.status >= 300) {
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

app.post("/api/roadmap/:id/vote", roadmapWriteProtection({
    maxActions: 3,
    cooldown: 2000
}), async (req, res) => {
    if (!validRoadmapEventId(req.params.id)) {
        return res.status(400).json({ error: "Identifiant d'événement invalide" })
    }
    try {
        const id = encodeURIComponent(req.params.id)
        const result = await fetchRoadmapAPI(req, `/events/${id}/vote`, { method: "POST" })
        if (result.status >= 200 && result.status < 300) roadmapCacheExpiresAt = 0
        return res.status(result.status).json(result.data)
    } catch (error) {
        console.error("Roadmap vote unavailable:", error.message)
        return res.status(502).json({ error: "Vote temporairement indisponible" })
    }
})

app.post("/api/roadmap/:id/reactions", roadmapWriteProtection({
    maxActions: 20,
    cooldown: 500
}), async (req, res) => {
    if (!validRoadmapEventId(req.params.id)) {
        return res.status(400).json({ error: "Identifiant d'événement invalide" })
    }
    const allowedReactions = new Set([
        "thumbs_up", "heart", "fire", "party",
        "eyes", "lightbulb", "thinking", "thumbs_down"
    ])
    const reactionType = req.body?.reaction_type
    if (typeof reactionType !== "string" || !allowedReactions.has(reactionType)) {
        return res.status(400).json({ error: "Type de réaction invalide" })
    }
    try {
        const id = encodeURIComponent(req.params.id)
        const result = await fetchRoadmapAPI(req, `/events/${id}/reactions`, {
            method: "POST",
            body: { reaction_type: reactionType }
        })
        if (result.status >= 200 && result.status < 300) roadmapCacheExpiresAt = 0
        return res.status(result.status).json(result.data)
    } catch (error) {
        console.error("Roadmap reaction unavailable:", error.message)
        return res.status(502).json({ error: "Réaction temporairement indisponible" })
    }
})


// Fichiers statiques
app.use(express.static(DIST_DIR))

app.get("/{*path}", (req, res, next) => {
    res.sendFile(path.join(DIST_DIR, "index.html"), error => {
        if (error) next(error)
    })
})

// Gestion des erreurs
app.use((error, req, res, next) => {
    console.error("Server error:", error.message)

    if (res.headersSent) return next(error)

    res.status(500).json({ error: "Internal server error" })
})

app.listen(PORT, "0.0.0.0", () => {
    console.log(`Raidtech Hub server listening on port ${PORT}`)
})
