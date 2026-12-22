// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * The kernel's uuid columns at the boundary (audit_events.tenant_id,
 * subject_id, version_id, actor_id; D-040). `asUuid` returns the canonical
 * lowercase text — what Postgres renders for `uuid::text`, and so what the
 * seal hashes: an id hashed in another case would never verify against the
 * database row.
 */

export type Uuid = string & { readonly __kernelUuid: true };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function asUuid(value: string): Uuid {
  if (!UUID.test(value)) throw new Error(`"${value}" is not a hyphenated uuid`);
  return value.toLowerCase() as Uuid;
}
