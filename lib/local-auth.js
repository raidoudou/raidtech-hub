// Local administrator account, used when no OIDC provider is configured.
//
// The account is stored in DATA_DIR/hub.db with a scrypt password hash.
// While no account exists, the Hub prints a one-time setup code in its
// logs: creating the first account requires that code, so only someone
// with access to the container logs can claim the Hub.

import fs from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto"
import { promisify } from "node:util"
import { settings } from "./settings.js"

const scryptAsync = promisify(scrypt)

const SCRYPT = { N: 16384, r: 8, p: 1 }
const KEY_LENGTH = 64

export const USERNAME_MAX = 64
export const PASSWORD_MIN = 10
export const PASSWORD_MAX = 256

export function openAuthDatabase(dataDir = settings.dataDir) {
    fs.mkdirSync(dataDir, { recursive: true })

    const db = new DatabaseSync(path.join(dataDir, "hub.db"))
    db.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS admins (
            username TEXT PRIMARY KEY COLLATE NOCASE,
            password_hash TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
    `)
    return db
}

let database = null

function db() {
    database ??= openAuthDatabase()
    return database
}

export function adminExists() {
    return db().prepare("SELECT 1 FROM admins LIMIT 1").get() !== undefined
}

async function hashPassword(password) {
    const salt = randomBytes(16)
    const hash = await scryptAsync(password, salt, KEY_LENGTH, SCRYPT)
    return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join(
        "$"
    )
}

async function verifyPassword(password, stored) {
    const [algorithm, N, r, p, salt, hash] = stored.split("$")
    if (algorithm !== "scrypt") return false

    const expected = Buffer.from(hash, "base64")
    const actual = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length, {
        N: Number(N),
        r: Number(r),
        p: Number(p)
    })
    return timingSafeEqual(actual, expected)
}

// A fixed hash, checked when the username is unknown, so that a wrong
// username takes as long to reject as a wrong password.
const dummyHash = hashPassword(randomBytes(16).toString("hex"))

export function validateCredentials(username, password) {
    if (typeof username !== "string" || typeof password !== "string") {
        return "Nom d'utilisateur ou mot de passe manquant."
    }
    const name = username.trim()
    if (!name || name.length > USERNAME_MAX || /[\u0000-\u001f]/.test(name)) {
        return `Le nom d'utilisateur doit faire entre 1 et ${USERNAME_MAX} caractères.`
    }
    if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
        return `Le mot de passe doit faire entre ${PASSWORD_MIN} et ${PASSWORD_MAX} caractères.`
    }
    return null
}

// Create the first administrator. Returns false if one already exists:
// the check and the insert are one statement, run after the hashing, so
// two simultaneous setups cannot both create an account.
export async function createAdmin(username, password) {
    const passwordHash = await hashPassword(password)
    const result = db()
        .prepare(
            `INSERT INTO admins (username, password_hash, created_at)
             SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM admins)`
        )
        .run(username.trim(), passwordHash, new Date().toISOString())
    return result.changes === 1
}

// Return the stored username if the credentials are valid, otherwise null.
export async function checkAdmin(username, password) {
    if (typeof username !== "string" || typeof password !== "string") return null

    const row = db()
        .prepare("SELECT username, password_hash FROM admins WHERE username = ?")
        .get(username.trim())

    if (!row) {
        await verifyPassword(password, await dummyHash)
        return null
    }

    return (await verifyPassword(password, row.password_hash)) ? row.username : null
}

// --- One-time setup code ---

let setupCode = null

// Return the current setup code, creating and logging it if needed.
// Returns null once an administrator exists.
export function ensureSetupCode() {
    if (adminExists()) {
        setupCode = null
        return null
    }

    if (!setupCode) {
        setupCode = randomBytes(6).toString("hex").toUpperCase()
        console.log("")
        console.log("============================================================")
        console.log(" No administrator account yet.")
        console.log(` Setup code: ${setupCode}`)
        console.log(" Open the Hub and click the profile button to create it.")
        console.log("============================================================")
        console.log("")
    }

    return setupCode
}

export function checkSetupCode(code) {
    const current = ensureSetupCode()
    if (!current || typeof code !== "string") return false

    const expected = Buffer.from(current)
    const actual = Buffer.from(code.trim().toUpperCase())
    return actual.length === expected.length && timingSafeEqual(actual, expected)
}

export function clearSetupCode() {
    setupCode = null
}

// --- Brute-force protection: failed attempts per IP address ---

const FAILURE_WINDOW = 15 * 60 * 1000
const MAX_FAILURES = 5
const failures = new Map()

export function retryAfterSeconds(ip) {
    const entry = failures.get(ip)
    if (!entry) return 0

    const elapsed = Date.now() - entry.since
    if (elapsed >= FAILURE_WINDOW) {
        failures.delete(ip)
        return 0
    }

    return entry.count >= MAX_FAILURES ? Math.ceil((FAILURE_WINDOW - elapsed) / 1000) : 0
}

export function recordFailure(ip) {
    const now = Date.now()
    const entry = failures.get(ip)

    if (!entry || now - entry.since >= FAILURE_WINDOW) {
        failures.set(ip, { since: now, count: 1 })
    } else {
        entry.count++
    }

    if (failures.size > 5000) {
        for (const [key, value] of failures) {
            if (now - value.since >= FAILURE_WINDOW) failures.delete(key)
        }
    }
}

// Count a login attempt before checking the password, so that parallel
// requests cannot all get past the limit. Returns the seconds to wait if
// the limit is reached (the attempt is then not counted), otherwise 0.
// A successful login clears the counter with clearFailures().
export function reserveAttempt(ip) {
    const retryAfter = retryAfterSeconds(ip)
    if (retryAfter > 0) return retryAfter
    recordFailure(ip)
    return 0
}

export function clearFailures(ip) {
    failures.delete(ip)
}

// --- Cap on simultaneous password checks (scrypt is CPU and memory heavy) ---

export const MAX_CONCURRENT_CHECKS = 4
let activeChecks = 0

// Returns false when too many checks are running.
export function startCheck() {
    if (activeChecks >= MAX_CONCURRENT_CHECKS) return false
    activeChecks++
    return true
}

export function endCheck() {
    activeChecks--
}
