// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
// The chain-builder mockup's cast and its three-route matrix
// (design/approvals/mockups/03-chain-builder.html), shared by the S5 tests.
import type { Person } from "../people/resolve";
import type { Band, RoutesContext } from "./routes";

export const P = {
  kiyer: "p-kiyer", // office manager — the manager-map fallback
  rsharma: "p-rsharma",
  srao: "p-srao",
  averma: "p-averma",
  nbhat: "p-nbhat",
  pnair: "p-pnair",
  vkrishnan: "p-vkrishnan",
  req: "p-requester",
} as const;

export const PEOPLE: Person[] = [
  { id: P.kiyer, manager_person_id: P.vkrishnan },
  { id: P.rsharma, manager_person_id: P.vkrishnan },
  { id: P.srao, manager_person_id: P.rsharma },
  { id: P.averma, manager_person_id: P.vkrishnan },
  { id: P.nbhat, manager_person_id: P.vkrishnan },
  { id: P.pnair, manager_person_id: P.vkrishnan },
  { id: P.vkrishnan, manager_person_id: P.vkrishnan }, // the CFO's entry points back to her: a self edge
  { id: P.req, manager_person_id: P.rsharma },
];

const rm = { target: { kind: "requester_manager" as const } };
const person = (id: string) => ({ target: { kind: "person" as const, person_id: id } });

// Each seat is its own object: structuredClone keeps shared references shared.
export const MATRIX: Band[] = [
  { below: 25000, steps: [{ seats: [{ ...rm }] }] },
  {
    at_least: 25000,
    below: 500000,
    steps: [
      { seats: [{ ...rm, delegate_person_id: P.srao }] },
      { seats: [person(P.averma), person(P.nbhat)] },
    ],
  },
  {
    at_least: 500000,
    steps: [
      { seats: [{ ...rm }] },
      { seats: [person(P.averma), person(P.pnair)] },
      { seats: [person(P.vkrishnan)] },
    ],
  },
];

export const ctx: RoutesContext = {
  hasAmountField: true,
  people: PEOPLE,
  fallbackPersonId: P.kiyer,
};
export { person, rm };
