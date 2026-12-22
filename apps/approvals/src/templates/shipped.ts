// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
import type { Band } from "../chains/routes";
import type { Field } from "./fields";

/**
 * The three shipped templates (PRD F1), ready to clone and adapt. Their default
 * chain names no person — a template can't know the workspace's people — so it
 * is one band with the requester's manager; the admin adds thresholds and
 * approvers (packets/S5.md ruling 6).
 */
export interface ShippedTemplate {
  name: string;
  fields: Field[];
  routes: Band[];
}

const MANAGER_ONLY: Band[] = [{ steps: [{ seats: [{ target: { kind: "requester_manager" } }] }] }];

export const SHIPPED_TEMPLATES: ShippedTemplate[] = [
  {
    name: "Spend request",
    fields: [
      { key: "vendor", type: "short_text", label: "Vendor", required: true, max_length: 200 },
      {
        key: "amount",
        type: "amount",
        label: "Amount",
        required: true,
        recurring_allowed: true,
        threshold_basis: "annualised",
        help: "For a subscription, the monthly amount; approvals use the yearly total.",
      },
      {
        key: "cost_centre",
        type: "select",
        label: "Cost centre",
        required: true,
        options: ["Operations", "Sales", "Marketing", "Engineering", "Design", "Finance", "People"],
      },
      {
        key: "gl_line",
        type: "short_text",
        label: "GL / budget line",
        required: true,
        max_length: 120,
        help: "The account or budget line this is booked to.",
      },
      { key: "needed_by", type: "date", label: "Needed by", required: false },
      {
        key: "quote",
        type: "link",
        label: "Quote or invoice",
        required: false,
        help: "A link to the document. Supporting documents are kept by reference.",
      },
      {
        key: "justification",
        type: "long_text",
        label: "Why is this needed?",
        required: true,
        max_length: 2000,
      },
    ],
    routes: MANAGER_ONLY,
  },
  {
    name: "PTO request",
    fields: [
      {
        key: "leave_type",
        type: "select",
        label: "Type of leave",
        required: true,
        options: ["Annual", "Sick", "Unpaid", "Other"],
      },
      { key: "first_day", type: "date", label: "First day away", required: true },
      { key: "last_day", type: "date", label: "Last day away", required: true },
      {
        key: "cover",
        type: "short_text",
        label: "Who covers for you",
        required: false,
        max_length: 200,
      },
      { key: "notes", type: "long_text", label: "Notes", required: false, max_length: 1000 },
    ],
    routes: MANAGER_ONLY,
  },
  {
    name: "Content sign-off",
    fields: [
      { key: "title", type: "short_text", label: "Title", required: true, max_length: 200 },
      {
        key: "draft",
        type: "link",
        label: "Draft",
        required: true,
        help: "A link to the draft to review.",
      },
      { key: "publish_on", type: "date", label: "Publishing on", required: true },
      {
        key: "channel",
        type: "select",
        label: "Where it appears",
        required: true,
        options: ["Website", "Blog", "Social", "Email", "Press"],
      },
      {
        key: "notes",
        type: "long_text",
        label: "Notes for reviewers",
        required: false,
        max_length: 1000,
      },
    ],
    routes: MANAGER_ONLY,
  },
];
