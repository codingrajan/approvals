// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * `@newideas/kernel-approvals/chain` — the chain evaluator and step clocks
 * alone (kernel §3: importable without the rest of the schema), for a
 * consumer that keeps no subjects or versions (wholesalelists).
 */
export {
  type Approval,
  type ChainAction,
  type ChainPolicy,
  type ChainRefusal,
  type ChainState,
  type ChainStep,
  type ChainViolationCode,
  type Seat,
  evaluateChain,
} from "../core/chain";
export { type WorkingCalendar, reminderDueAt } from "../core/clock";
