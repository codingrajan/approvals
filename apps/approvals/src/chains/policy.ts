// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Rajan Agarwal
/**
 * Compiles a template's bands into the kernel `chain` policy (kernel §3):
 * each band's steps, in order, guarded by the band's thresholds, with every
 * seat resolved to a person. The kernel evaluates; nothing here does
 * (packets/S5.md ruling 2). Who "Requester's manager" is gets settled by the
 * caller at submit (S6 passes resolveRequesterManager), so the kernel only
 * ever sees a fully named chain.
 */
import type { ChainPolicy, ChainStep } from "@newideas/kernel-approvals/chain";
import type { Band, SeatTarget } from "./routes";

export function toKernelPolicy(
  bands: readonly Band[],
  resolveSeat: (target: SeatTarget) => string | null,
): ChainPolicy {
  const steps: ChainStep[] = bands.flatMap((band, b) => {
    const when = {
      ...(band.at_least !== undefined ? { atLeast: band.at_least } : {}),
      ...(band.below !== undefined ? { below: band.below } : {}),
    };
    return band.steps.map((step, s) => ({
      seats: step.seats.map((seat, k) => {
        const approver = resolveSeat(seat.target);
        if (!approver)
          throw new Error(`unresolved seat: band ${b + 1} step ${s + 1} seat ${k + 1}`);
        return seat.delegate_person_id
          ? { approver, delegate: seat.delegate_person_id }
          : { approver };
      }),
      ...(Object.keys(when).length > 0 ? { when } : {}),
    }));
  });
  return { kind: "chain", steps };
}
