# Configuration for the consolidated → FHIR pipeline

What has to be set, outside the code, for the SEDISH roaming-care stack in this repo and the
iSantePlus instances that feed it to work end to end:

```
iSantePlus EMRs ──(mpi-client, real time)──────▶ OpenHIM /CR/fhir ──▶ OpenCR
iSantePlus EMRs ──(xds-sender / ips, on demand)─▶ OpenHIM /SHR/ips ──▶ SHR ──▶ IPS bundle back to the EMR
iSantePlus EMRs ──(CHARESS site sync)──▶ consolidated_db (Consolidé)
consolidated_db ──▶ data-pipeline-consolidated-server ──▶ OpenHIM /consolidated/fhir
                                                           └─▶ fhir-router-mediator ──▶ /CR/fhir  (Patient)
                                                                                    └─▶ /SHR/fhir (clinical)
```

Configuration lives in three places: the HIE host's `.env` plus the package files in this repo
(sections 1 to 3, and the package reference in section 6), secrets kept out of the repo, and each
iSantePlus instance, which is configured by hand in the legacy UI (section 4).

## 1. Before deploying

| What | Who provides it | Used by |
|---|---|---|
| A MySQL user with `SELECT` on `consolidated_db`, and the HIE host's IP allowed to reach Consolidé's MySQL port | CHARESS | `CONSOLIDATED_*` |
| The OpenHIM root (`root@openhim.org`) password | Whoever set up OpenHIM core | `OPENHIM_API_PASSWORD`, and `mediator.api.password` in the OpenCR and SHR `config.json` |
| Per-site OpenHIM client passwords (`.env.site-clients`, gitignored) | HIE team, held outside the repo | each EMR's `mpi-client.security.authtoken` |
| The password for the `shr` user in `.htpasswd-shr` | HIE team | anyone reading `https://shr.<domain>` |
| DNS for every subdomain in `SUBDOMAINS`, pointing at the HIE host | HIE team | nginx / Let's Encrypt |

## 2. HIE host `.env`

Start from `.env.hie` (`cp .env.hie .env`). The README mentions a `.env.example`, which does not
exist. Add the following to `.env`:

```bash
# Domain (nginx, certificates)
DOMAIN_NAME=haitihie.uwdigi.org
SUBDOMAINS=openhimconsole.haitihie.uwdigi.org,openhimcore.haitihie.uwdigi.org,openhimcomms.haitihie.uwdigi.org,opencr.haitihie.uwdigi.org,shr.haitihie.uwdigi.org   # plus isanteplus/hueh/lapaix/keycloak/grafana if deployed
RENEWAL_EMAIL=<email>
STAGING=false
INSECURE=false

# OpenHIM config importer. Must equal the root password core actually has, and the
# mediator.api.password committed in the OpenCR and SHR config.json files.
OPENHIM_API_PASSWORD=<openhim root password>

# data-pipeline-consolidated-server (SYNC mode, the default)
CONSOLIDATED_HOST=<Consolidé MySQL host>
CONSOLIDATED_PORT=3306
CONSOLIDATED_USER=<read-only user>
CONSOLIDATED_PASS=<password>
PIPELINE_DB_PW=<local pipeline-db root password>    # default: pipeline
```

Optional, with their defaults:

| Variable | Default | Notes |
|---|---|---|
| `PIPELINE_IMAGE` | `ghcr.io/digi-uw/sedish-fhir-pipeline:main` | `sedish-fhir-pipeline:local` after `build-custom-images.sh` |
| `FHIR_ROUTER_IMAGE` | `ghcr.io/digi-uw/fhir-router-mediator:main` | `fhir-router-mediator:local` to build locally |
| `SHR_IMAGE` | `itechuw/shared-health-record:develop` | Must be a `develop` build: the IPS source-key route is not on `main` |
| `OPENHIM_USER` / `OPENHIM_PASS` | `consolidated` / `consolidated` | One OpenHIM client for the pipeline and the router. It must match the `consolidated` client in `openhim-import.json`, and the router uses it as `SELF_CLIENT_ID`. |
| `RECONCILE_RETRACT_EVERY` | `3600` | Seconds between reconcile passes that retract deleted records |
| `FHIR_DB_NAME` | `fhir` | |
| `NATIONAL_ID_SYSTEM` | `http://isanteplus.org/openmrs/fhir2/6-biometrics-national-reference-code` | Must match OpenCR `config.json` and SHR `fpnidSystem` |
| `SOURCE_KEY_SYSTEM` | `http://sedish-haiti.org/fhir/source-key` | Must match OpenCR `internalid`, SHR `mpiSystem` and the EMRs' `mpi-client.source.keySystem` |
| `MSPP_SITE_SYSTEM` | `http://sedish-haiti.org/fhir/mspp-site` | Facility tag on every resource |
| `DRUG_SYSTEM` | `http://isanteplus.org/openmrs/drug` | |
| `PHONE_ATTRIBUTE_NAME` | `Telephone Number` | Person attribute name for `Patient.telecom` (used by the OpenCR phone rule) |

The system URIs are only ever overridden as a set. If you change one, change it in the OpenCR and
SHR `config.json` files and on every EMR too.

**DIRECT mode** (no local copy, needs write access on Consolidé): CHARESS creates the `fhir`,
`sqlmesh` and `sqlmesh__fhir` schemas plus one user with `SELECT` on `consolidated_db` and `ALL` on
the three schemas. Then `cp docker-compose.direct.yml docker-compose.yml` in the package,
point `CONSOLIDATED_*` at that user, and leave `PIPELINE_DB_PW` unset.

## 3. Build and deploy

```bash
./build-custom-images.sh   # required: builds opencr-es:local (OpenCR matching does not work without it)
./build-image.sh           # required after any change under packages/

./instant package init -n database-postgres                 --env-file .env
./instant package init -n database-mysql                    --env-file .env
./instant package init -n interoperability-layer-openhim    --env-file .env
./instant package init -n reverse-proxy-nginx               --env-file .env
./instant package init -n fhir-datastore-hapi-fhir          --env-file .env
./packages/fhir-datastore-hapi-fhir/post-deploy.sh
./instant package init -n client-registry-opencr            --env-file .env
./instant package init -n shared-health-record-fhir         --env-file .env
./instant package init -n fhir-router-mediator              --env-file .env   # before the pipeline
./instant package init -n data-pipeline-consolidated-server --env-file .env
```

- **Use `instant`, not raw `docker stack deploy`, for OpenCR and HAPI.** Their compose files name
  configs with `${..._DIGEST:?err}`, which the instant deploy helper sets. A plain
  `docker stack deploy` fails on them.
- **OpenHIM channels and clients are only imported into an empty Mongo.** On an existing OpenHIM, run
  `packages/interoperability-layer-openhim/importer/restore-config.sh`. It inserts the missing
  clients and channels without touching existing ones. Then force-restart `client-registry-opencr_opencr`
  and `shared-health-record_shr` so they re-register their mediator config.
- **The import no longer creates users.** Core owns the root account, so `OPENHIM_API_PASSWORD`
  has to be its real password or the import fails with 401.
- **OpenCR's Postgres is now a named volume** (`opencr-postgres-data`). The first deploy of this PR
  over an older stack starts with an empty registry, because the old data sat in an anonymous volume.
- **HAPI moves from 6.0.1 to 7.0.3**, which migrates the JPA schema on start. Rehearse it on a copy
  of the live SHR Postgres volume first.
- Remove the old `data-pipeline-isanteplus` stack from an existing host if it is still running.

## 4. iSantePlus instances

The three SEDISH instances are not deployed from this repo. They were configured by hand under
Administration → Advanced Settings (global properties), with module sources in
[charess-org/iSantePlus](https://github.com/charess-org/iSantePlus). The values below were read
from the running instances over REST on 2026-11-19. Secrets are left out.

### 4a. Instances

| Instance | Site | `registration.msppCode` | OpenHIM client (`mpi-client.msg.sendingApplication`) | m2sys BioPlugin (`m2sys-biometrics.local-service.url`) |
|---|---|---|---|---|
| `18.246.60.181` | Sainte Claire d'Assise | `54111` | `isanteplus-54111` | `charess.fortiddns.com:8214` |
| `54.187.112.61` | Ste Anne | `75101` | `isanteplus-75101` | `charess.fortiddns.com:8216` |
| `44.247.29.106` | Ste Hélène | `73106` | `isanteplus-73106` | `charess.fortiddns.com:8215` |

`registration.msppCode` must equal the `mspp_code` the pipeline sees for that site in Consolidé.
The mpi-client builds the SEDISH source key from it (`<msppCode>-<patient_id>`), and that key is how
the real-time feed and the pipeline converge on one OpenCR source record.

### 4b. Modules

All three run the same set. These are the ones that take part in the HIE:

| Module | Version | Role |
|---|---|---|
| `santedb-mpiclient` | 1.1.10-SNAPSHOT | Real-time Patient feed to OpenCR, golden ID (`ECID`) write-back |
| `fhir2` | 1.11.0 | Serialises the Patient the mpi-client sends |
| `xds-sender` | 2.5.8-SNAPSHOT | IPS retrieval (`xdssender.ipsEndpoint`); also still carries the old clinical push |
| `registration` | 1.0.0-SNAPSHOT | Registration form, `registration.msppCode`, biometric forwarding |
| `registrationapp` / `registrationcore` | 2.2.1 / 2.2.0 | Patient registration, "Continuité des Soins → Importer" (IPS) |
| `m2sys-biometrics` | 1.2.4 | Fingerprint capture; source of the national biometric code used by OpenCR rule 1 |
| `outgoing-message-exceptions` | 1.1.1 | Error handlers for the PIX/PDQ/CCD senders |

The standalone `ips` module (`openmrs-module-ips`) is **not installed** on any instance, although
its `ips.*` properties are present. See 4e.

### 4c. Identifier systems (database, once per instance)

Without these rows fhir2 sends identifiers with no `system` and OpenCR rejects the patient with
"no identifier for internalid". This can only be set in SQL:

```sql
INSERT INTO fhir_patient_identifier_system
  (patient_identifier_type, url, name, creator, date_created, retired, uuid)
SELECT t.patient_identifier_type_id, m.url, t.name, 1, NOW(), 0, UUID()
FROM patient_identifier_type t
JOIN (
  SELECT 'iSantePlus ID' name,                 'http://isanteplus.org/openmrs/fhir2/3-isanteplus-id' url UNION ALL
  SELECT 'Biometrics National Reference Code', 'http://isanteplus.org/openmrs/fhir2/6-biometrics-national-reference-code' UNION ALL
  SELECT 'Code National',                      'http://isanteplus.org/openmrs/fhir2/5-code-national' UNION ALL
  SELECT 'Code ST',                            'http://isanteplus.org/openmrs/fhir2/6-code-st' UNION ALL
  SELECT 'Code PC',                            'http://isanteplus.org/openmrs/fhir2/9-code-pc'
) m ON m.name = t.name
WHERE NOT EXISTS (
  SELECT 1 FROM fhir_patient_identifier_system f
  WHERE f.patient_identifier_type = t.patient_identifier_type_id
);
```

Restart OpenMRS afterwards. If the instance runs the custom fhir2 build that seeds rows 3 and 4
itself, and those primary keys already exist, fhir2 fails to start and takes registration and the
iSantePlus UI down with it. Clear the colliding rows before deploying that build.

### 4d. Client Registry (mpi-client)

Same on all three unless a site value is noted.

| Property | Value | Notes |
|---|---|---|
| `mpi-client.endpoint.format` | `fhir` | |
| `mpi-client.security.authType` | `basic` | |
| `mpi-client.endpoint.cr.addr` | `https://openhimcore.haitihie.uwdigi.org/CR/fhir` | Switches the feed on |
| `mpi-client.endpoint.pix.addr` | same | Where the Patient is actually posted. Its default is `127.0.0.1`. |
| `mpi-client.endpoint.pdq.addr` | same | MPI search. Often absent on a fresh instance; create it. |
| `mpi-client.endpoint.match.addr` | `https://openhimcore.haitihie.uwdigi.org/CR/match` | Registry candidates shown during registration. **Set on 44 only**; blank on 18 and 54. |
| `mpi-client.msg.sendingApplication` | `isanteplus-<msppCode>` | OpenHIM client ID (Basic-Auth username) |
| `mpi-client.security.authtoken` | the client's password | Basic-Auth password |
| `mpi-client.msg.sendingFacility` | `LOCAL` | |
| `mpi-client.msg.remoteApplication` / `remoteFacility` | `OPENCR` / `NATIONAL_DC` | |
| `mpi-client.backgrounThreads` | `true` | Save never blocks on OpenHIM (spelling is the module's) |
| `mpi-client.source.keySystem` | `http://sedish-haiti.org/fhir/source-key` | Must match `SOURCE_KEY_SYSTEM` |
| `mpi-client.goldenRecordUuid` | `5c827da5-4858-4f3d-a50c-62ece001efea` | OpenCR golden-record tag. Empty means no golden ID is ever stored. |
| `mpi-client.pid.local` / `pid.correlation` | `LOCAL` / `LOCAL` | |
| `mpi-client.pid.enterprise` / `pid.nhid` | `ENT_ID` / `ENTID` | |
| `mpi-client.pid.autoXref` | `Code ST,Code National,Code PC` | |
| `mpi-client.reg.mothersName` | `First Name of Mother` | Feeds OpenCR rule 3 |
| `mpi-client.reg.patientTelephoneNumber` | `Telephone Number` | Feeds OpenCR rule 4 |
| `mpi-client.reg.birthPlaceConcept` | `165194AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA` | |

- The golden ID is stored on the `ECID` identifier type, which this mpi-client finds by its fixed
  HaitiCore uuid (`f54ed6b9-f5b9-4fd5-a588-8f7561a78401`). `mpi-client.pid.goldenRecordType`
  (set to `ECID` on 18 only) is not read by this version.
- To create a property that does not exist yet, `POST /openmrs/ws/rest/v1/systemsetting` with
  `{"property": ..., "value": ...}`. Posting to `/systemsetting/<name>` only updates an existing one.
- Use `openhimcore.*`, not `openhimconsole.*`. Posting to the console host returns 200 and does nothing.

### 4e. IPS (patient summary from the SHR)

**What runs today.** The "Continuité des Soins → Importer" button calls the deployed xds-sender,
which fetches the consolidated IPS from the SHR mediator when this property is set:

| Property | Value |
|---|---|
| `xdssender.ipsEndpoint` | `https://openhimcore.haitihie.uwdigi.org/SHR/ips` |
| `xdssender.oshr.username` / `.password` | `openmrs` / its password: the OpenHIM client the SHR calls use |

It looks the patient up by iSantePlus ID. Those IDs are issued per site, so the same value can belong
to different people at different sites.

**What replaces it.** The `ips` module from `openmrs-module-ips` (legacy `1.x` branch) looks the
patient up by source key instead, and checks that the returned patient is the local one before showing it.
Its properties are already set on all three instances:

| Property | Value |
|---|---|
| `ips.url` | `https://openhimcore.haitihie.uwdigi.org/SHR/ips` |
| `ips.username` / `ips.password` | `ips` / its password (the `ips` OpenHIM client) |
| `ips.identifierType` | `iSantePlus ID` (fallback lookup only) |
| `ips.concept` | blank: the summary is fetched each time and not stored |
| `registration.msppCode` | the site code (4a): switches the lookup to the source key |

Installing it means deploying `ips-*.omod` together with the rebuilt `registrationapp`, which
requires it, then removing `xds-sender`, clearing `.openmrs-lib-cache` and restarting. The steps are
in `openmrs-module-ips/DEPLOY.md`. The source-key route needs the SHR built from `develop`, which is
this PR's default.

### 4f. Clinical push from the EMR (xds-sender)

With this PR the SHR's only clinical writer is the pipeline. The instances still carry the old
direct-push endpoints, pointing at the retired `sedish.net` host:

| Property | Current value | Target |
|---|---|---|
| `xdssender.exportCcdEndpoint` | `https://sedish.net:8082/openmrs/ws/rest/exportccd/ccd` | empty string |
| `xdssender.repositoryEndpoint` | `http://sedish.net:5001/xdsrepository` | empty string |
| `xdssender.mpiEndpoint` | `https://openhimcore.haitihie.uwdigi.org/CR/fhir` | leave (lookups only) |
| `xdssender.notificationsPullPoint.endpoint` | `https://openhimcore.haitihie.uwdigi.org/SHR/notifications` | no OpenHIM channel serves this path |
| `xdssender.pullNotificationsTaskInterval` | 3600 on 18; 86400 on 54 and 44 | |

Set the endpoints to an empty string; do not delete the rows. A deleted `exportCcdEndpoint` is
recreated with its default on restart. The `xds-sender` 2.6.1 omod this PR bundles is the version
that skips cleanly on an empty endpoint; the instances run 2.5.8-SNAPSHOT.

### 4g. Other site-specific settings

- **Biometrics:** `m2sys-biometrics.*` and `registration.localServiceUrl` point at each site's
  BioPlugin port (4a). Only 18 has cloud ABIS keys, `m2sys-biometrics.national-service.url` and
  `registrationcore.biometrics.implementation = m2sysbiometrics.M2SysEngine`.
- **registrationcore MPI:** `registrationcore.mpi.implementation` is `Fhir` on 44 and `PixPdq` on
  18 and 54. The PIX/PDQ endpoints still point at `sedish.net:5001`.

### 4h. Verify on each instance

1. Register a test patient. The OpenHIM console shows `POST /CR/fhir` from `isanteplus-<msppCode>`
   with 200/201, and the patient gets an `ECID` identifier within a few seconds.
2. On that patient, "Continuité des Soins → Importer" returns a summary through `/SHR/ips`.
3. Complete an encounter. After the next Consolidé sync and pipeline cycle it appears in the SHR,
   and OpenCR still has one source record for the patient.

## 5. Verify the HIE side

```bash
docker service ls | grep -E 'fhir-pipeline|pipeline-db|fhir-router|opencr|shr'
docker service logs -f data-pipeline-consolidated-server_fhir-pipeline   # sync → plan → push cycles
docker exec $(docker ps -qf name=openhim_mongo) mongo openhim --quiet \
  --eval 'db.channels.find({}, {name:1, urlPattern:1}).forEach(printjson)'
```

Expect the channels `/consolidated/fhir`, `/CR/fhir`, `/CR/match`, `/SHR/fhir` and `/SHR/ips`.

| Symptom | Cause |
|---|---|
| `/consolidated/fhir` returns 404 | Channel not imported (Mongo was not empty). Run `restore-config.sh`. |
| Pipeline "Access denied" | Consolidé grant or IP allowlist missing |
| Router or pipeline image pull `unauthorized` | GHCR package private. Make it public or use the `:local` tag. |
| OpenCR or SHR missing from OpenHIM's mediator list | `mediator.api.password` in its `config.json` is not the OpenHIM root password |
| OpenCR never matches anything | `opencr-es:local` not built, so the similarity plugin is missing |
| `POST /CR/fhir` 500 "no identifier for internalid" | Section 4c seed missing on the EMR, or OpenMRS not restarted |
| `POST /CR/fhir` 401 | `sendingApplication`/`authtoken` do not match the OpenHIM client |
| IPS lookup by source key returns 404 | SHR image not built from `develop` |
| hapi-fhir crash-loops on a missing `hapi` database | `hapi_db_config` failed. It now exits non-zero; check its logs. |

## 6. Package reference

What each package in this PR reads, and what it has to agree with.

**`data-pipeline-consolidated-server`** (`docker-compose.yml`, `docker-compose.direct.yml`, `package-metadata.json`)
- Services `pipeline-db` (MySQL 8, `--sql-mode=` because the copied data has zero dates, volume
  `pipeline-db-data`) and `fhir-pipeline` (on `openhim_public` and a private `pipeline` network).
- Reads `CONSOLIDATED_*` as its source (`SRC_*`) and writes FHIR tables to `pipeline-db`.
- Posts to OpenHIM `/consolidated/fhir` as `OPENHIM_USER`. The five `SQLMESH__VARIABLES__*` system URIs
  come from section 2.

**`fhir-router-mediator`** (`docker-compose.yml`, `package-metadata.json`)
- Service `fhir-router` on port 3000. Its name and port are what the `/consolidated/fhir` route targets.
- `CR_URL` / `SHR_URL` default to `http://openhim-core:5001/CR/fhir` and `/SHR/fhir`.
- `UPSTREAM_USERNAME`, `SELF_CLIENT_ID` and `UPSTREAM_PASSWORD` all come from `OPENHIM_USER`/`OPENHIM_PASS`.
  `SELF_CLIENT_ID` is what tells a pipeline-owned record from an EMR-written one, which is enriched
  and never replaced.

**`client-registry-opencr`** (`config/config.json`, `decisionRules.json`, `mediator.json`, `PatientRelationship.json`, compose files)
- Image `itechuw/opencr:develop`. Elasticsearch is `opencr-es:local` (ES 7.9.1 + phonetic +
  string-similarity-scoring 0.0.6).
- The entrypoint copies `config.json` and `PatientRelationship.json` into writable paths, because
  OpenCR writes back to both at startup.
- `matching.boostMode: replace`. The thresholds in `decisionRules.json` assume it.
- Decision rules, all deterministic, potential 3 / auto 4 except rule 1:
  1. national biometric code, exact, auto-links on its own
  2. given + family + gender exact, birth date Damerau-Levenshtein 0.8
  3. given + family + birth date exact, mother's given name Jaro-Winkler 0.8
  4. phone + given + family + gender, exact
  5. given and family transposed, birth date + gender exact
- `systems.internalid` includes `http://sedish-haiti.org/fhir/source-key`; `clients` lists the
  per-site IDs so CRUX shows which site wrote a record.
- `mediator.api.password` must be the OpenHIM root password.

**`shared-health-record-fhir`** (`config/config.json`, `config/mediator.json`, `package-metadata.json`)
- `SHR_IMAGE` defaults to `itechuw/shared-health-record:develop`.
- `app.mpiSystem` (source key), `app.fpnidSystem` (biometric code) and `app.isantePlusSystem` must
  match the pipeline's system URIs. `mpiLinkOnly: true`.
- `mediator.json` registers `SHR - Consolidated IPS` on `^/SHR/ips.*$` (GET, roles `emr` and `shr`)
  and removes the old `/SHR/fhir/ips` and Laboratory channels.
- `mediator.api.password` must be the OpenHIM root password.

**`fhir-datastore-hapi-fhir`** (`docker-compose.yml`, `importer/docker-compose.config.yml`, `importer/create-db.js`, `package-metadata.json`)
- Image `jembi/hapi:v7.0.3-wget` (`HF_IMAGE_TAG`).
- `hapi_db_config` runs on `node:18-alpine` against `postgres_public`. It creates the `hapi` user
  and database from `HF_POSTGRESQL_USERNAME`/`PASSWORD`/`DATABASE`, and exits non-zero on failure.
- `IPS_ENABLED=true`.

**`interoperability-layer-openhim`** (`importer/volume/openhim-import.json`, `openhimConfig.js`, `restore-config.sh`, `config/console-default.json`)
- Clients: `consolidated` (pipeline and router), `openmrs` (xds-sender), `ips` (ips module),
  `openshr` (SHR to CR), and `isanteplus-54111`, `isanteplus-75101`, `isanteplus-73106`,
  `isanteplus-remote`, plus the older per-facility clients. All EMR-facing ones have role `emr`.
- Channels: `/consolidated/fhir` → `fhir-router:3000`, `/CR/fhir` and `/CR/match` → `opencr:3000`,
  `/SHR/fhir` and `/SHR/ips` → `shr:3000`.
- The console's `host` is `openhimcomms.haitihie.uwdigi.org`.

**`reverse-proxy-nginx`**
- `shr.*` requires Basic auth from `package-conf-secure/.htpasswd-shr` (user `shr`).
- The OpenHIM console's `/config/` is served `Cache-Control: no-store`.

**`emr-isanteplus`** (only the stack's own EMR containers, not the three SEDISH instances)
- `post-start.sh` sets `mpi-client.msg.sendingApplication` and `mpi-client.security.authtoken` to
  `FACILITY_ID`, and no longer sets any `xdssender.*` property.

## 7. Known gaps

- The SHR read password's hash is committed in `.htpasswd-shr` and should move out of the repo.
- OpenCR `config.json` still lists `shr-pipeline` and does not list `isanteplus-remote` or `ips`,
  which exist as OpenHIM clients.
- The `/SHR/fhir` channel still allows the `pipeline` role, which no client has any more.
- `config.yaml` deploys `lnsp-mediator`, although its comment says it is not in active use.
- On the instances: the `ips` module is not installed, `xdssender` still points clinical push at
  `sedish.net`, `mpi-client.endpoint.match.addr` is set on 44 only, and xds-sender is 2.5.8-SNAPSHOT
  rather than 2.6.1.
- All three instances answer `GET /openmrs/ws/rest/v1/systemsetting` without authentication, and
  that includes secrets such as `mpi-client.security.authtoken` (checked 2026-11-19). Anyone who can
  reach port 8080 can read the OpenHIM client passwords. This needs fixing with CHARESS, and the
  exposed credentials rotating.
