# Pos-Mobile-App - OpenCode Instructions

## Overview
React Native Android-first POS terminal. Offline-first with WatermelonDB/SQLite. Must stay contract-aligned with backend.

## Before Changes
1. Read [../docs/README.md](../docs/README.md) and [../docs/architecture/ARCHITECTURE.md](../docs/architecture/ARCHITECTURE.md)
2. Check [../docs/implementation/ROADMAP.md](../docs/implementation/ROADMAP.md) - **MOB-01 WatermelonDB spike vs RN 0.87 New Architecture is BLOCKER**
3. Review git status/diff in this repo

## Architecture Requirements
- **Offline DB:** WatermelonDB + SQLite. Schema must mirror server model
- **Sync:** Queue changes offline, sync on reconnect. Follow [../docs/api/SYNC-CONTRACT.md](../docs/api/SYNC-CONTRACT.md)
- **Idempotency:** Client-generated UUIDs per transaction. Handle duplicate UUID = success. **Halve-and-retry** on batch failure
- **Clocks:** Use **server-anchored monotonic clocks** for sale timestamps
- **Auth:** Online employee PIN sessions bound to the device/store; cache the online-issued session for temporary offline selling. Offline PIN verification/caching is deferred (OPEN-DECISIONS #11). Token-based device auth
- **Calculations:** Use tax/rounding settings from sync payload; 3-decimal precision
- **Printing:** Custom Kotlin thermal printer module + raster fallback for non-Latin scripts
- **Tooling:** Babel decorators configured, nav/secure storage/crypto libs, landscape lock, release keystores
- **Schema versioning:** Respect minimum supported version flag

## Rules
- **Spike first:** Run WatermelonDB v0.28 compatibility spike against RN 0.87.1 New Architecture before business logic
- **Contract alignment:** Any sync/schema change must be coordinated with backend
- **Offline correctness:** Never block checkout offline. Queue safely - no transaction loss
- **Money/tax:** Follow approved strategy for shared logic (file copy with synced tests initially)
- **No guessing:** Flag unresolved decisions ([../docs/architecture/OPEN-DECISIONS.md](../docs/architecture/OPEN-DECISIONS.md))
- **No migrations/deps/app code changes without approval. No commit/push/deploy unless asked**
- **Update docs if approved architecture changes**
