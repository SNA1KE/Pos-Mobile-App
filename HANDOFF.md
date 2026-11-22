# POS Mobile App - Developer Handoff

## 1. Purpose and repository

This repository contains the React Native Android POS terminal:

- React Native 0.87.1 and React 19.2.3;
- Android-first UI with landscape-oriented POS screens;
- WatermelonDB 0.28.0 backed by SQLite;
- local catalog, checkout settings, sales, receipts and inventory snapshots;
- device enrollment;
- online employee PIN sign-in and cached-session shift sale gates;
- sale upload with idempotency and batch halve-and-retry;
- unified event pull and remote-sale/inventory consumers.

The companion web/backend repository is `../Pos-Web-Admin`.

Canonical project documentation is under `../docs/`. The approved architecture record is `../POS_Architecture_Changes.pdf` and extracted text is `../POS_Architecture_Changes_extracted.txt`.

## 2. Shared architecture

The mobile app does not own server authority. It owns an offline local ledger:

1. Device enrollment obtains a store-bound device bearer token.
2. The app caches the token and store configuration in WatermelonDB app settings.
3. An employee signs in online with a PIN and receives an opaque employee-session token.
4. The app opens a shift online.
5. Checkout reads cached products, variants and settings and writes a local receipt atomically.
6. The app uploads pending receipts through `/api/sync` or `/api/sync/sales`.
7. The backend commits the sale/inventory/outbox atomically.
8. The app reconciles local delivery status and pulls server events.

Offline selling is supported only with an already-issued employee session and open shift. Offline PIN verification is not implemented.

## 3. Current implementation status

### Implemented and source/build verified

- App entry and enrollment/terminal screen split.
- Store-bound device credential persistence.
- Employee sign-in/logout and cached shift state.
- Shift open/close calls.
- WatermelonDB schema v5 and local SQLite database.
- Product and variant local cache.
- Exact decimal money and quantity calculations.
- Local sale, line and tender ledger.
- Local receipt persistence before network upload.
- Batch sale upload and recursive halve-and-retry.
- Catalog pull and unified event pull.
- Inventory balance model and event/snapshot apply logic.
- Remote sale models and receipt merging.
- Cursor precision as decimal strings/`BigInt`.
- Android debug/release Gradle builds.
- Mobile TypeScript and ESLint.

### Implemented but not fully verified

- Offline sale creation/restart/reconnect on a real reliable Android environment.
- Inventory snapshot integration and event consumer propagation.
- Same-device reconciliation for every remote/local conflict case.
- Unified event pull in repeated real-device operation.
- Two-device synchronization.
- Real SQLite migration testing.
- Remote sale detail UI.
- Shift synchronization beyond direct open/close state.

### Partially implemented

- Offline checkout is complete enough to persist and queue, but not stock-authoritative across devices.
- Catalog sync works, with a durable cursor.
- Sale upload is implemented but not the complete bidirectional sync engine.
- Employee sessions cache only online-issued state.
- Inventory snapshot exists and is wired into terminal sync, but application behavior has limited real-device evidence.

### Not implemented

- Offline PIN verification or PIN hash caching.
- Background sync service.
- Thermal printer native module.
- Stale-cursor detection/full resync.
- Shift event pull and shift history sync.
- Outbox applied-event UI/operational controls.
- Release keystore/production signing.

### Requires product or architecture decision

- Offline PIN trust and revocation model.
- Minimum supported app/schema version.
- Currency/cash/tax rounding policy.
- Stale-cursor and retained-outbox policy.
- Shift reassignment after close.
- Offline stock authority and stock reservation model.

## 4. Entry points and source map

Key files:

- `App.tsx`: chooses enrollment or terminal based on cached device config.
- `src/db/database.ts`: production SQLite adapter.
- `src/db/create.ts`: adapter-agnostic database factory.
- `src/db/schema.ts`: schema v5 and migrations.
- `src/db/models.ts`: WatermelonDB models.
- `src/db/settings.ts`: config, cursor and snapshot settings.
- `src/screens/EnrollmentScreen.tsx`: device enrollment.
- `src/screens/EmployeeLoginScreen.tsx`: online PIN sign-in.
- `src/screens/ShiftOpenScreen.tsx`: opening float.
- `src/screens/ShiftCloseModal.tsx`: close drawer.
- `src/screens/TerminalScreen.tsx`: terminal orchestration.
- `src/screens/CheckoutModal.tsx`: checkout UI.
- `src/screens/ReceiptModal.tsx`: local receipt UI.
- `src/screens/CatalogScreen.tsx`: catalog browsing.
- `src/sales/local.ts`: local sale commit/read model.
- `src/sales/upload.ts`: sale queue and batch retry.
- `src/sales/money.ts`: exact decimal calculations.
- `src/sync/engine.ts`: catalog/event/snapshot synchronization.
- `src/sync/apply.ts`: event application.
- `src/sync/api.ts`: HTTP contract.
- `src/ops/api.ts`, `src/ops/storage.ts`: employee/shift API and cache.

Tests:

- `__tests__/App.test.tsx`
- `__tests__/ops.test.ts`
- `__tests__/ops-screens.test.tsx`
- `__tests__/sales.test.ts`
- `__tests__/sync.test.ts`
- `__tests__/terminal.test.tsx`

## 5. Navigation and screens

The app is state-based rather than using a navigation package:

- `App.tsx` loads device config.
- no config: `EnrollmentScreen`.
- config present: `TerminalScreen`.

`TerminalScreen` handles:

- app lifecycle and network reconnect;
- employee/shift status;
- catalog/event synchronization;
- initial inventory snapshot;
- checkout config refresh;
- pending sale upload;
- catalog search;
- receipt history.

The UI expects landscape tablets but the Android activity supports normal orientation changes.

## 6. Local database

Production SQLite is:

```text
src/db/database.ts
```

Schema version is 5 in `src/db/schema.ts`.

Tables:

- `app_settings`
- `products`
- `variants`
- `sync_events`
- `local_sales`
- `local_sale_lines`
- `local_sale_tenders`
- `remote_sales`
- `remote_sale_lines`
- `remote_sale_tenders`
- `inventory_balances`

Money, quantity and cursor values are strings. Do not convert them to JavaScript `number` values.

Server timestamps are stored as epoch milliseconds in local models. The sale contract also records exact ISO timestamps for upload.

The schema migrations:

- v1: catalog;
- v2: local sale/line/tender;
- v3: employee-session/shift fields;
- v4: remote sales and inventory balance tables;
- v5: recreate `sync_events.position` as `TEXT` and copy existing values.

Only LokiJS test migrations have been used for most automated verification. The v3-to-v5 SQL migration has not been verified against the real on-device SQLite adapter.

## 7. Device enrollment

Relevant route:

```text
GET/POST device enrollment in src/app/api/devices
```

The terminal sends a one-time device token and server URL. The backend derives tenant/store/device identity from the credential. The app caches:

- device server URL;
- bearer token;
- store id/name;
- catalog and sync cursor settings.

Revoked or expired credentials remain enough to open cached data but sync is rejected by the server.

## 8. Employee login and shifts

Employee login route:

```text
POST /api/sync/employees/login
Authorization: Bearer <device-token>
```

The app stores only:

- the online-issued session token;
- session id;
- expiry;
- employee identity;
- open shift id/details.

The app blocks a local sale unless:

- checkout settings exist;
- an employee is selected;
- `employeeSessionId` exists;
- `employeeSessionToken` exists;
- `shiftId` exists.

The shift and session are included in every queued sale.

Legacy local receipts created before schema v3 have no session/shift link. Upload marks them `LEGACY_SALE` and keeps them for review instead of fabricating server data.

## 9. Offline checkout

`createLocalSale()` in `src/sales/local.ts`:

1. validates settings, employee and shift/session;
2. validates 1-200 exact-decimal lines;
3. validates 1-20 cash/check/external tenders;
4. computes exact subtotal, tax, total and change;
5. creates client UUID;
6. writes sale, line and tender rows in one `db.write` transaction.

No network call is made while the local ledger commit occurs.

The app does not currently perform offline stock reservation or decrement local inventory at checkout. Server stock is authoritative and sale events/snapshot must reconcile the terminal later.

## 10. Sale upload and idempotency

`src/sales/upload.ts`:

- pending sale list is ordered oldest first;
- each sale retains its original client UUID and exact payload;
- duplicate or lost-response retries resolve to the server's original sale;
- permanent domain rejection is stored for review;
- network/transport failures leave the sale pending;
- a batch of multiple sales uses `/api/sync`;
- a retryable batch error recursively splits it at the midpoint;
- each complete sale is acknowledged independently;
- no atomic sale unit is split.

New receipts use the direct sale contract. The batch wrapper is implemented in `src/sales/api.ts`.

## 11. Catalog and event synchronization

`syncCatalog()` and `syncEvents()` in `src/sync/engine.ts`:

- read the local cursor;
- request a page;
- apply the page atomically;
- persist the cursor;
- stop at `hasMore = false`;
- reject cursor non-progress;
- retry a bounded page limit.

The unified pull is `/api/sync/events`. It applies:

- product events;
- inventory adjusted/balance-changed events;
- sale-completed events;
- future event types only if `applyEventsPage()` recognizes them.

Unknown event types are skipped/reconciled according to `src/sync/apply.ts`; do not assume every event is a product event.

The initial inventory snapshot:

```text
GET /api/sync/inventory/snapshot
```

The app fetches it only when no snapshot watermark is set for the store. It replaces store inventory balances and records the snapshot watermark. It does not advance the global event cursor.

This snapshot wiring exists in `TerminalScreen.tsx`, but its behavior has not been comprehensively verified on real SQLite/two devices.

## 12. Local reconciliation

For a pulled `sale.completed` event:

- if a matching `LocalSale` exists with the same server sale id, skip a duplicate remote row;
- if a matching client sale exists with a different server id, conflict;
- otherwise create remote sale/line/tender rows.

The terminal receipt list merges local and remote sales and deduplicates by `clientSaleId`. `ReceiptModal` currently has only complete handling for local receipts; remote receipt detail is incomplete.

Event position/idempotency is tracked in `sync_events` and via local reconciliation.

## 13. Android configuration

Repository-native versions:

- React Native 0.87.1
- Gradle wrapper 9.4.1
- AGP/React Native managed plugin
- compile/target/build tools 36
- min SDK 24
- NDK 27.1.12297006
- Kotlin 2.2.0
- New Architecture enabled
- Hermes enabled

WatermelonDB compatibility has only been proven for the exact spike configuration:

- RN 0.87.1
- WatermelonDB 0.28.0
- New Architecture
- Hermes
- Android API 35 emulator
- compile/target 36
- JDK 17

Known native workaround:

- root Android build enables `buildConfig` for Android library subprojects;
- the app avoids decorators and uses `_getRaw`/`_setRaw`;
- `babel.config.js` has no decorator plugin in the current source, despite package metadata.

Do not assume compatibility with every RN patch level or future package release.

## 14. Setup on a new Windows PC

### Install software

1. Node.js 22.11 or newer.
2. npm.
3. Android Studio with:
   - Android SDK Platform 36;
   - Android SDK Build Tools 36;
   - Android NDK 27.1.12297006;
   - Android Emulator;
   - API 35 emulator for matching the historical verification.
4. JDK 17.
5. Git.

Set environment variables:

```powershell
$env:JAVA_HOME="<path-to-JDK-17>"
$env:ANDROID_HOME="<path-to-Android-SDK>"
$env:Path="$env:ANDROID_HOME\platform-tools;$env:ANDROID_HOME\emulator;$env:JAVA_HOME\bin;$env:Path"
```

The Gradle wrapper will use JDK 17 if selected as the Android Studio Gradle JDK.

### Clone and install

```powershell
git clone <mobile-repository-url>
cd Pos-Mobile-App
npm install --legacy-peer-deps
```

Use legacy peer resolution for the exact current dependency tree. The historical spike found that `@nozbe/with-observables@1.6.0` declares React 16-18 peers while React 19 is installed.

Do not commit `node_modules`, `.gradle`, build outputs or keystores.

### Start Metro

```powershell
npm start
```

To clear Metro cache if needed:

```powershell
npx react-native start --reset-cache
```

### Start an emulator

```powershell
emulator -list-avds
emulator -avd <avd-name> -no-snapshot-load -no-boot-anim
adb devices
```

When using an emulator on the old local setup, connect the Metro and API through separate reverse mappings:

```powershell
adb reverse tcp:8081 tcp:8081
adb reverse tcp:3000 tcp:3000
```

The app currently needs an accessible server URL, normally `http://127.0.0.1:3000` only if `adb reverse` is active.

### Run Android

Start Metro in one terminal, then:

```powershell
npm run android
```

Equivalent Gradle commands:

```powershell
cd android
.\gradlew.bat assembleDebug
.\gradlew.bat assembleRelease
.\gradlew.bat installDebug
```

APK locations are normally:

- `android/app/build/outputs/apk/debug/app-debug.apk`
- `android/app/build/outputs/apk/release/app-release.apk`

The release build currently signs with the debug keystore. Generate and secure a production keystore before any release.

### Tests

```powershell
npm test -- --runInBand
npx tsc --noEmit
npm run lint
```

Current rerun:

- TypeScript passed;
- lint passed;
- Jest: 59/60 passed;
- one `ops-screens.test.tsx` employee PIN test timed out at 5 seconds.

Android Gradle:

```powershell
cd android
.\gradlew.bat assembleDebug assembleRelease
```

The latest local rerun passed both variants.

## 15. Android testing limitations

- Emulator `adb shell input text` does not reliably trigger React Native numeric/decimal TextInputs.
- Clipboard paste works more reliably for regular text fields.
- The old environment had `eth0` DOWN, so `10.0.2.2` was unreliable; `adb reverse` was required.
- A second emulator could not be driven reliably.
- No physical Android device verification exists.
- Real SQLite migration testing is missing.
- Release/R8 behavior has not been established as a production readiness signal.

Both release and debug manifest overlays currently set `usesCleartextTraffic="true"`. Release networking should be reviewed and replaced with TLS where applicable.

## 16. Test evidence

Automated/local evidence:

- Mobile Jest historically reported 60/60 passing in E2E reports.
- Current rerun is 59 passing, 1 timeout.
- TypeScript passes.
- ESLint passes.
- Android `assembleDebug` and `assembleRelease` pass in the current checkout.
- WatermelonDB spike passed in one exact API 35 emulator configuration.
- LokiJS tests exercise schema and sync/sales behavior, not real SQLite native storage.

Historical emulator evidence:

- device enrollment and catalog sync performed on an emulator;
- employee login and shift open performed;
- local sale/restart/reconnect/sync was reported in E2E-21;
- named-volume PostgreSQL and backup migration were verified separately.

Not proven:

- two independent devices;
- real inventory snapshot propagation across devices;
- real SQLite v3→v5 migration;
- physical device behavior;
- production R8/release trust;
- stale-cursor recovery;
- background sync.

## 17. Known bugs and risks

1. Employee PIN screen Jest test currently times out.
2. Numeric/decimal TextInputs are difficult to drive with adb.
3. Emulator networking may require ADB reverse.
4. Real SQLite migration v3→v5 is untested.
5. Remote receipt detail is incomplete.
6. Inventory sale depletion events exist, but two-device propagation is unverified.
7. No offline stock authority/reservation.
8. No shift event pull.
9. No stale-cursor/full-resync.
10. Release uses debug signing and cleartext traffic.
11. No physical-device or production release verification.

## 18. Priority roadmap

### P0

1. Fix and rerun the employee PIN screen test.
2. Complete a real disconnected sale test on a reliable emulator or physical device:
   - create local sale;
   - force stop/restart;
   - reconnect;
   - sync exactly once;
   - verify PostgreSQL.
3. Test v3→v5 migration against a real SQLite adapter.
4. Run and verify initial inventory snapshot.
5. Complete same-device reconciliation tests.
6. Complete two-device sale and inventory acceptance.

### P1

- remote receipt detail;
- shift event pull and reconciliation;
- stale-cursor/full-resync behavior;
- final `/api/sync` contract;
- background sync and retry scheduling;
- TLS-only release manifest;
- production keystore/signing;
- exact Android/Node environment lock.

### P2

- thermal printer native Kotlin module;
- offline PIN policy/implementation;
- offline stock reservation;
- real background sync/UI observability;
- landscape/tablet UX hardening.

## 19. Developer rules

- preserve `AGENTS.md`;
- never convert money or quantity values into JS floats;
- never fabricate a shift/session for a legacy receipt;
- never mark a local receipt synced without a successful server acknowledgement;
- keep batch and direct sale payloads aligned with backend validation;
- treat event cursor delivery as at-least-once;
- keep schema/migration and sync-contract changes coordinated across both repositories;
- do not commit secrets or release keystores;
- do not assume emulator behavior equals physical-device behavior.
