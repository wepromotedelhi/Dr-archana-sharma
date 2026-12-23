# Security Specification — Naraina Dental Centre Lead Backend

## 1. Data Invariants
1. **Default-Deny Catch-All**: No read or write is permitted outside explicitly declared `/leads/{leadId}` and `/admins/{adminUid}` rules.
2. **PII Isolation on Leads**: Patient names, phone numbers, emails, and dental queries stored in `/leads/{leadId}` can ONLY be read (`get`, `list`), modified (`update`), or deleted (`delete`) by a verified clinic admin (`wepromote.in@gmail.com` with `email_verified == true`, or a UID listed in `/admins/{uid}`).
3. **Write-Only Public Intake**: Unauthenticated website visitors may ONLY `create` a lead document with `type` in `['contact', 'appointment', 'whatsapp_click', 'phone_click']`, `status == 'new'`, exact allowed keys (`hasOnly`), bounded string sizes, and server timestamps (`request.time`).
4. **Admin Field Isolation**: Public intake requests cannot inject `adminNotes`, `updatedByUid`, `isAdmin`, or arbitrary ghost fields.
5. **Immutable Audit Fields**: `createdAt` and `type` cannot be altered on update; `updatedAt` must always equal `request.time`.
6. **Verified Identity**: Admin checks against email strictly require `request.auth.token.email_verified == true`.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return `PERMISSION_DENIED`)
1. Unauthenticated `list` on `/leads`.
2. Signed-in non-admin Google user `get` on `/leads/{leadId}`.
3. Signed-in non-admin Google user `list` on `/leads`.
4. Spoofed admin email with `email_verified: false` reading `/leads`.
5. Public `create` on `/leads/{leadId}` with `status: "booked"` instead of `"new"`.
6. Public `create` on `/leads/{leadId}` with ghost field `{ isVerified: true }`.
7. Public `create` on `/leads/{leadId}` injecting `adminNotes: "hacked"`.
8. Public `create` on `/leads/{leadId}` with `type: "manual"`.
9. Public `create` with spoofed client `createdAt` timestamp (not `request.time`).
10. Public `create` with oversized `message` (> 2000 chars) or invalid document ID (`../../bad` or > 128 chars).
11. Admin `update` attempting to alter immutable `createdAt` or `type`.
12. Non-admin `create` into `/admins/{ownUid}` to self-assign admin privileges.
