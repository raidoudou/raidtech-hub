# ⚡ RAIDTECH HUB

### Your self-hosted services, unified.

<p align="center">
  <img src="public/img/icon.png" width="110" alt="Raidtech Hub">
</p>

<p align="center">
  <strong>One interface. One ecosystem. Full control.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/RAIDTECH-HUB-8B5CF6?style=for-the-badge">
  <img src="https://img.shields.io/badge/SELF--HOSTED-YES-22C55E?style=for-the-badge">
  <img src="https://img.shields.io/badge/DOCKER-SUPPORTED-2496ED?style=for-the-badge&logo=docker&logoColor=white">
  <img src="https://img.shields.io/badge/LICENSE-MIT-green?style=for-the-badge">
</p>

<img width="1852" height="1034" alt="Raidtech Hub screenshot" src="screenshot.jpg" />

---

## 🚀 About

**Raidtech Hub** is a customized self-hosted dashboard developed as part of the Raidtech ecosystem. It is based on [Honey](https://github.com/dani3l0/honey) by dani3l0 (see [Credits](#-credits)).

It provides a centralized interface to access services, manage applications and monitor infrastructure, while bringing the Raidtech project roadmap directly into the Hub.

Built around simplicity, customization and control, Raidtech Hub brings together essential tools for managing a self-hosted environment.

## ✨ Features

| Feature | Description |
|---|---|
| 🏠 Dashboard | Centralized access to services |
| ⚙️ Administration | Manage and configure applications |
| 📊 Monitoring | Optional Uptime Kuma integration |
| 🔄 Synchronization | Synchronize managed monitors with the public status page |
| 🔐 Authentication | Built-in administrator account, or any OpenID Connect provider (Authentik...) |
| 🧭 Roadmap | Optional: browse public project updates, upcoming features and released changes |
| 💬 Community feedback | Vote on feedback items and react to roadmap entries |
| 🔔 Release notifications | Get an in-app indicator when new roadmap items are released |
| 🖼️ Image viewer | Open roadmap images in an enlarged viewer |
| 🎨 Custom UI | Personalized interface, styles and visual components |
| 🧩 Integrations | Connected services within the Raidtech ecosystem |

Signed in as an administrator, the **Services** page has an edit mode: change, delete, add a service, or drag a card to reorder. The buttons and forms are in French.

<img alt="The Services page in edit mode: eight example services, each with an edit and a delete button, and a button to add one" src="docs/images/services.jpg" />

## 🔗 Integrations

Every integration is optional: with only `SESSION_SECRET` set, the Hub runs with a local administrator account, no Roadmap and no Uptime Kuma. Each one is enabled by setting its variables (see the [Configuration Reference](#-configuration-reference)).

### Uptime Kuma

Enabled when `KUMA_URL`, `KUMA_USERNAME` and `KUMA_PASSWORD` are set. Raidtech Hub integrates directly with Uptime Kuma through Socket.IO.

Implemented capabilities:

- Create monitoring instances for managed services.
- Update existing monitor names and URLs.
- Remove monitors managed by Raidtech Hub.
- Synchronize monitors with the Raidtech public status page.
- Preserve existing status page groups and monitor memberships.
- Reuse existing monitors when possible.

### Authentication

The Hub picks its authentication mode at startup:

- **Local administrator account** (default, no `OIDC_*` variable set). On first start, the Hub prints a one-time setup code in its logs. Open the Hub, click the profile button and enter that code to create the administrator account. Only someone with access to the container logs can therefore claim the Hub. The password is stored as a scrypt hash in `data/hub.db`, and failed login attempts are limited per IP address.
- **OpenID Connect** (Authentik or any OIDC provider), when all four `OIDC_*` variables are set, using `openid-client`. Members of `ADMIN_GROUP` are administrators.

Forgotten local password: run `docker exec <container> node scripts/reset-admin.js`, then create the account again with the new setup code printed in the logs.

### Roadmap (ShipShipShip)

Enabled when `ROADMAP_URL` is set. The Hub displays public roadmap entries from a [ShipShipShip](https://github.com/GauthierNelkinsky/ShipShipShip) instance, such as the [Raidtech Roadmap](https://roadmap.raidtech.xyz/). Without it, the Roadmap button and page are hidden.

Implemented capabilities:

- Browse public entries by status: Released, Feedback Status and Upcoming.
- Open an entry to view its details, tags, dates and content.
- Vote on entries in the Feedback Status category.
- React to other roadmap entries with predefined reactions.
- See reaction counts and the current user's interaction state.
- Display a notification indicator when new entries are released.
- Enlarge roadmap images in an integrated image viewer.
- Retrieve roadmap data through a Hub API proxy with short-lived caching.

<img alt="The Roadmap page with example entries: a counter per status, the Released, Upcoming and Feedback filters, and released entries with their date, tag and votes" src="docs/images/roadmap.jpg" />

Roadmap voting and reactions are available without requiring a Hub account. The Hub proxy applies origin validation, rate limits and cooldowns to write actions.

Rate limits are applied per client IP, as computed by Express from `TRUST_PROXY`. Set it to the exact number of reverse proxies in front of the Hub, and do not expose port 4173 directly to the Internet: otherwise a client could forge `X-Forwarded-For`.

## 🛠️ Technology Stack

| Component | Technology |
|---|---|
| Runtime | Node.js 26 (24+ supported) |
| Frontend build | Vite 5 |
| Backend | Express 5 |
| Authentication | OpenID Connect |
| Monitoring communication | Socket.IO Client |
| HTTP security | Helmet |
| Session management | Express Session, persisted in SQLite (`node:sqlite`) |
| Deployment | Docker |
| Version control | Git / GitHub |

## 🏗️ Architecture

```text
                   USER
                     |
                     v
             +---------------+
             |  RAIDTECH HUB |
             |               |
             |  Dashboard    |
             |  Backend API  |
             |  Roadmap UI   |
             +-------+-------+
                     |
       +-------------+-------------+
       |             |             |
       v             v             v
 +-----------+ +-----------+ +----------------+
 | Authentik  | | Uptime    | | Raidtech       |
 | OIDC      | | Kuma      | | Roadmap API    |
 +-----------+ +-----+-----+ +----------------+
                     |
                     v
             +---------------+
             | Raidtech      |
             | Status Page   |
             +---------------+
```

## 📦 Installation

### Requirements

- Docker (with Docker Compose)
- Git
- A reverse proxy serving the Hub over HTTPS
- Optional: an OpenID Connect provider such as Authentik (otherwise the Hub uses a local administrator account)
- Optional: an Uptime Kuma instance for monitoring integration
- Optional: a ShipShipShip instance for the Roadmap

### 1. Clone the repository

```bash
git clone https://github.com/raidoudou/raidtech-hub.git
cd raidtech-hub
```

### 2. Configure environment variables

```bash
cp .env.example .env
```

Fill in `.env` for your own environment (see the [Configuration Reference](#-configuration-reference)).

**Never commit this file or share its contents.**

### 3. Build and start

```bash
docker compose up -d --build
```

On first start, the default configuration from `public/config/config.json` is copied to `./config` without overwriting existing files. Sessions are stored in `./data`.

The application listens on port **4173**, bound to `127.0.0.1` by default in `docker-compose.yaml`: put your reverse proxy in front of it.

See [Deploy with Docker Compose](#-deploy-with-docker-compose) for the complete walkthrough: Authentik provider, reverse proxy, checks, updates and backups.

<details>
<summary>Without Docker Compose</summary>

```bash
docker build -t raidtech-hub:latest .

docker run -d \
  --name raidtech-hub \
  --restart unless-stopped \
  -p 127.0.0.1:4173:4173 \
  -v "$(pwd)/config:/app/dist/config" \
  -v "$(pwd)/data:/app/data" \
  --env-file .env \
  raidtech-hub:latest
```

</details>

### Upgrading from an earlier version

- Add the `./data` volume, otherwise sessions are lost when the container is recreated.
- Services now have a stable `id`. Existing `config.json` files are migrated automatically on first start.
- The container now runs Node as the unprivileged `node` user. The entrypoint fixes the ownership of the mounted `config` and `data` directories automatically.
- Since v1.1.0, the `managedByHoney` field of services is renamed `managedByHub`. Existing `config.json` files are migrated automatically on first start.
- Since v1.1.0, integrations have no Raidtech defaults. Set `ROADMAP_URL` to keep the Roadmap, and set `KUMA_PARENT_GROUP_ID`, `KUMA_STATUS_PAGE_SLUG` and `KUMA_STATUS_PAGE_GROUP` explicitly if you relied on the former defaults (`7`, `raidtech`, `Raidtech Web Services`).

## 🚢 Deploy with Docker Compose

This walkthrough deploys the Hub on a server with Docker Compose, behind an HTTPS reverse proxy. The examples use `hub.example.com` for the Hub and `auth.example.com` for Authentik: replace them with your own domains.

### 1. Choose the authentication

Generate the session secret with `openssl rand -hex 32` and put it in `SESSION_SECRET`. It is the only required variable.

**Local administrator account:** leave every `OIDC_*` variable unset and go to step 2. You will create the account on first start (step 4).

**Authentik (or another OIDC provider):** in Authentik, create an **OAuth2/OpenID Provider** and an **Application** that uses it:

| Setting | Value |
|---|---|
| Client type | Confidential |
| Redirect URI | `https://hub.example.com/auth/callback` |
| Scopes | `openid`, `profile`, `email` |

Then create a group named `Raidtech Hub Admins` (or the value of `ADMIN_GROUP`) and add the users who may edit services. Authentik sends group membership in the `groups` claim of the `profile` scope.

Copy these values into `.env`:

| Authentik | `.env` |
|---|---|
| OpenID Configuration Issuer (`https://auth.example.com/application/o/<slug>/`) | `OIDC_ISSUER` |
| Client ID | `OIDC_CLIENT_ID` |
| Client Secret | `OIDC_CLIENT_SECRET` |
| Redirect URI | `OIDC_REDIRECT_URI` |

### 2. Prepare the server

```bash
git clone https://github.com/raidoudou/raidtech-hub.git
cd raidtech-hub
cp .env.example .env
nano .env    # fill in the values from step 1
```

The repository's `docker-compose.yaml` is ready to use:

```yaml
services:
  raidtech-hub:
    build: .
    image: raidtech-hub:latest
    container_name: raidtech-hub
    restart: unless-stopped
    env_file: .env
    volumes:
      - ./config:/app/dist/config   # config.json (services, UI settings)
      - ./data:/app/data            # sessions database
    ports:
      - "127.0.0.1:4173:4173"       # reachable only from the host
```

### 3. Configure the reverse proxy

The Hub must be served over HTTPS (session cookies are `Secure` by default), and the proxy must forward the `Host` header and the original scheme. Without them, admin changes are rejected with `403 Invalid request origin`.

**Proxy on the same host**, for example Caddy:

```caddyfile
hub.example.com {
    reverse_proxy 127.0.0.1:4173
}
```

or nginx:

```nginx
server {
    listen 443 ssl;
    server_name hub.example.com;
    # ssl_certificate / ssl_certificate_key ...

    location / {
        proxy_pass http://127.0.0.1:4173;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Keep `TRUST_PROXY=1`: there is exactly one proxy in front of the Hub.

**Proxy in another container** (Traefik, Nginx Proxy Manager, Caddy...): attach the Hub to the proxy's Docker network and remove the published port. Create a `docker-compose.override.yml` next to `docker-compose.yaml`:

```yaml
services:
  raidtech-hub:
    ports: !reset []
    networks:
      - proxy

networks:
  proxy:
    external: true   # name of your reverse proxy's network
```

Then point the proxy to `http://raidtech-hub:4173`. Docker Compose merges the override file automatically (the `!reset` tag needs Docker Compose 2.24 or later).

**Proxy on another machine**: publish `"4173:4173"` instead of `127.0.0.1:4173:4173`, and allow only the proxy's IP address in your firewall. Never expose port 4173 to the Internet: a client could then forge `X-Forwarded-For`.

### 4. Start and check

```bash
docker compose up -d --build
docker compose ps                        # STATUS should become "healthy"
curl http://127.0.0.1:4173/api/health    # {"status":"ok"}
docker compose logs -f raidtech-hub
```

The first log lines list the enabled features (authentication mode, Roadmap, Uptime Kuma).

- **Local account:** the logs show a `Setup code`. Open `https://hub.example.com`, click the profile button, enter the code and choose a username and a password (10 characters or more).
- **Authentik:** look for `Authentik OIDC discovery successful`. Then open `https://hub.example.com`, click the profile button and sign in with an account from the admin group.

Once signed in as an administrator, the edit button appears on the Services page.

### 5. Update

```bash
cd raidtech-hub
git pull
docker compose up -d --build
docker image prune -f    # remove the old image layers
```

`config` and `data` are kept: they live in host directories, outside the image.

### 6. Back up

Back up the `config` directory (services and UI settings), the `data` directory (sessions and the local administrator account) and your `.env` file. To restore, copy them back next to `docker-compose.yaml` and run `docker compose up -d`.

### Use the published image instead of building

Pushing a `v*` tag (for example `v1.0.0`) runs the `Create and publish a Docker image` workflow, which publishes the image to `ghcr.io/raidoudou/raidtech-hub` for `amd64` and `arm64`. You can then deploy without cloning the repository: keep only `docker-compose.yaml` and `.env`, and replace `build: .` and `image:` with:

```yaml
    image: ghcr.io/raidoudou/raidtech-hub:v1.0.0
```

To update, change the tag and run `docker compose pull && docker compose up -d`. A new GitHub package is private by default: make it public in its package settings, or run `docker login ghcr.io` on the server.

## 🔐 Configuration Reference

`.env.example` lists every variable with an example value.

### Authentication

| Variable | Required | Description |
|---|---|---|
| `SESSION_SECRET` | yes | Express session signing secret (long random string), unique to each instance |
| `OIDC_ISSUER` | OIDC only | OpenID Connect issuer URL |
| `OIDC_CLIENT_ID` | OIDC only | OIDC application client ID |
| `OIDC_CLIENT_SECRET` | OIDC only | OIDC client secret |
| `OIDC_REDIRECT_URI` | OIDC only | Authentication callback URL (`https://<hub>/auth/callback`) |
| `ADMIN_GROUP` | no | OIDC group granting admin rights (default `Raidtech Hub Admins`) |

Set all four `OIDC_*` variables to use an OIDC provider, or none to use the local administrator account. Setting only some of them stops the Hub with an error.

### Network

| Variable | Default | Description |
|---|---|---|
| `TRUST_PROXY` | `1` | Number of reverse proxies in front of the Hub, a list of trusted addresses, or `false` if exposed directly |
| `COOKIE_SECURE` | `true` | `true` (HTTPS only), `false` (local HTTP testing) or `auto` |
| `PORT` | `4173` | Listening port |
| `PUBLIC_URL` | | Public address of the Hub (`https://hub.example.com`), used to check where Roadmap votes come from. Defaults to the origin of `OIDC_REDIRECT_URI`, or to the request's own address |

### Uptime Kuma

| Variable | Default | Description |
|---|---|---|
| `KUMA_URL` | | Uptime Kuma instance URL |
| `KUMA_USERNAME` | | Uptime Kuma username |
| `KUMA_PASSWORD` | | Uptime Kuma password |
| `KUMA_PARENT_GROUP_ID` | | Optional ID of the Kuma `group` monitor that receives monitors created by the Hub |
| `KUMA_STATUS_PAGE_SLUG` | | Optional slug of a public status page to keep in sync |
| `KUMA_STATUS_PAGE_GROUP` | `Services` | Status page group where monitors are added |

The integration is enabled only when `KUMA_URL`, `KUMA_USERNAME` and `KUMA_PASSWORD` are all set. Otherwise the monitoring option is hidden from the service form.

### Roadmap

| Variable | Default | Description |
|---|---|---|
| `ROADMAP_URL` | | ShipShipShip instance (origin only). Leave empty to hide the Roadmap |

### Configuration files

The application reads its configuration from `/app/dist/config/config.json`. Mount a host directory at `/app/dist/config` to keep it. The default configuration lives in `public/config/config.json`.

## 🐳 Docker Details

The image is built in two stages:

1. A build stage installs all dependencies and builds the frontend with Vite.
2. The runtime stage (Node.js 26 Alpine) contains only production dependencies, the built frontend and the server.

At startup, `entrypoint.sh` initializes the configuration, fixes volume ownership, then starts the Express backend as the `node` user.

The container exposes port `4173` and includes a health check against `http://127.0.0.1:4173/api/health`.

## 🧑‍💻 Development

```bash
npm ci
npm run build          # build the frontend into dist/
npm run check          # syntax check of the server files
npm run format         # format the code with Prettier
```

The server code is split into:

| Path | Role |
|---|---|
| `server.js` | Express bootstrap: security headers, sessions, routers |
| `routes/` | `auth`, `services`, `kuma` and `roadmap` routes |
| `lib/` | Settings, config storage, session store, OIDC and Uptime Kuma helpers |
| `scripts/` | Maintenance scripts (`reset-admin.js`, `test-kuma-status.js`, syntax check) |

CI runs the formatting check, the syntax check, the frontend build and a Docker build on every pull request.

## 💾 Backup & Version Control

Raidtech Hub is developed in the open and its source code is available in this public GitHub repository.

**Repository:** [raidoudou/raidtech-hub](https://github.com/raidoudou/raidtech-hub)

Back up the `config` and `data` directories. Sensitive configuration, environment files and local runtime data are excluded through `.gitignore`.

## 🙏 Credits

Raidtech Hub is a fork of [Honey](https://github.com/dani3l0/honey) by **dani3l0**, which provides the original dashboard interface. The Raidtech customizations are listed in [docs/CUSTOMIZATIONS.md](docs/CUSTOMIZATIONS.md).

## 📄 License

The Raidtech changes are distributed under the [MIT License](LICENSE). The upstream Honey repository does not publish a license file: the code that comes from Honey remains the work of its author.

## 🧭 Project Vision

Raidtech Hub is part of the wider **Raidtech ecosystem**.

The objective is to create a unified environment for accessing, managing and monitoring self-hosted applications.

A centralized experience, designed around infrastructure ownership and flexibility.

---

<p align="center">
  <strong>RAIDTECH</strong>
  <br>
  <sub>Built for self-hosting. Designed for control.</sub>
</p>
