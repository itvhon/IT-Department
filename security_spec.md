# Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Default-Deny Safety Net**: All unmatched Firestore paths are denied for both reads and writes.
2. **Verified Identity Gate**: All reads and writes require Firebase Auth (`request.auth != null`), and all writes require `request.auth.token.email_verified == true`.
3. **PII Isolation & Owner Scoping**: `users/{userId}` contains PII (`email`, `displayName`, `photoURL`) and can only be read (`get`) by the owning user (`request.auth.uid == userId`) or a verified admin. `allow list` never permits blanket `isSignedIn()` reads and never invokes `get()`/`exists()`.
4. **Master Gate Parent Check**: All subcollections under `/users/{userId}/...` require `exists(/databases/$(database)/documents/users/$(userId))` before single-document reads/writes, plus `ownerId == request.auth.uid` on every document.
5. **Immutable Identity & Temporal Integrity**: `uid`, `id`, `ownerId`, and `createdAt` cannot be modified after creation. `createdAt == request.time` on `create`; `updatedAt == request.time` on `create` and `update`.
6. **Bounded Arrays & Strings**: Every string enforces `.size()` limits; `cmmsSections.items` enforces `.size() <= 500` and element type checks; `preferences.officeLayout` enforces `.keys().size() <= 40`.
7. **Terminal State Locking**: Once a `CmmsDelta` alert reaches `status == "resolved"`, non-admin users cannot downgrade or re-open it.
8. **No Self-Assigned Roles**: `users/{userId}` forbids `role`, `isAdmin`, or arbitrary extra fields (`hasOnly(...)`); `/admins/{adminUid}` rejects all client writes.

## 2. "Dirty Dozen" Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: Read or write `/users/u1` with `auth == null`.
2. **Unverified Email Write**: Create `/users/u1` with `auth.token.email_verified == false`.
3. **Cross-User PII Read**: Authenticated user `u2` calls `get(/users/u1)`.
4. **Blanket List Scraping**: Authenticated user `u2` calls `list(/users)` or `list(/users/u1/itNotes)`.
5. **Self-Assigned Admin Escalation**: Create `/users/u1` with extra ghost field `isAdmin: true` or `role: "admin"`, or write to `/admins/u1`.
6. **Identity Spoofing on Subcollection**: User `u1` creates `/users/u1/itNotes/note1` with `ownerId: "u2"`.
7. **Orphaned Subcollection Write**: Create `/users/u1/cmmsSections/assets__0` before `/users/u1` exists.
8. **ID Poisoning**: Create `/users/u1/itNotes/bad$id..with..slash` or a 300-char document ID.
9. **Timestamp Forgery**: Create `/users/u1/itNotes/n1` with client-supplied past `createdAt` instead of `request.time`.
10. **Immutable Field Tampering**: Update `/users/u1/itNotes/n1` changing `createdAt` or `ownerId`.
11. **Oversized Array / Denial of Wallet**: Create `/users/u1/cmmsSections/assets__0` with 501 items or a 10,000-char `title`.
12. **Terminal State Regression**: Non-admin user updates `/users/u1/deltas/d1` from `status: "resolved"` back to `status: "unacknowledged"`.
