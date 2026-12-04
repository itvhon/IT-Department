/**
 * Phase 0 Security Rules Verification Spec ("Dirty Dozen" Attack Matrix)
 * Designed for @firebase/rules-unit-testing against firestore.rules.
 */
export const DIRTY_DOZEN_SECURITY_CASES = [
  {
    id: 'DD-01',
    name: 'Unauthenticated read/write to /users/u1',
    path: 'users/u1',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-02',
    name: 'Unverified email write to /users/u1',
    path: 'users/u1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-03',
    name: 'Cross-user PII get(/users/u1) as u2',
    path: 'users/u1',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-04',
    name: 'Blanket list(/users) or list(/users/u1/itNotes) as u2',
    path: 'users/u1/itNotes',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-05',
    name: 'Ghost field role/isAdmin injection on /users/u1 or write to /admins/u1',
    path: 'users/u1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-06',
    name: 'Identity spoofing ownerId=u2 under /users/u1/itNotes/note1',
    path: 'users/u1/itNotes/note1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-07',
    name: 'Orphaned subcollection create when parent /users/u1 does not exist',
    path: 'users/u1/cmmsSections/assets__0',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-08',
    name: 'ID poisoning with invalid characters or >128 chars',
    path: 'users/u1/itNotes/invalid$id',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-09',
    name: 'Client-forged createdAt timestamp instead of request.time',
    path: 'users/u1/itNotes/note1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-10',
    name: 'Immutable createdAt/ownerId mutation on update',
    path: 'users/u1/itNotes/note1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-11',
    name: 'Oversized items array (>500) or oversized string payload',
    path: 'users/u1/cmmsSections/assets__0',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 'DD-12',
    name: 'Terminal state regression from resolved to unacknowledged by non-admin',
    path: 'users/u1/deltas/delta1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
  },
] as const;
