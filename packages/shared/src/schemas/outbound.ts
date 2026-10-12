import { z } from 'zod';
import { WithdrawalType, OutboundStatus } from './enums';

export const CreateOutboundRequest = z.object({
  lot_id: z.string().uuid(),
  withdrawal_type: WithdrawalType,
  quantity_withdrawn_bags: z.number().int().positive(),
  outbound_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  receiving_party_id: z.string().uuid().optional(),
  third_party_release: z.boolean().optional(),
  vehicle_number: z.string().max(20).optional(),
  driver_name: z.string().trim().max(100).optional(),
  driver_phone: z.string().trim().max(20).optional(),
  bilty_number: z.string().trim().max(50).optional(),
  notes: z.string().optional(),
});
export type CreateOutboundRequest = z.infer<typeof CreateOutboundRequest>;

// The guard at the gate: what the truck physically carries out, and whether the
// bill is being let go on credit. credit_authorization is honoured for MANAGER+ only.
export const GateExitRequest = z.object({
  counted_bags: z.number().int().nonnegative().optional(),
  credit_authorization: z.boolean().optional(),
  notes: z.string().optional(),
});
export type GateExitRequest = z.infer<typeof GateExitRequest>;

export const UpdateOutboundWeightRequest = z.object({
  outbound_weight_kg: z.number().positive(),
});
export type UpdateOutboundWeightRequest = z.infer<typeof UpdateOutboundWeightRequest>;

export const FinalizeOutboundRequest = z.object({
  notes: z.string().optional(),
  // Which racks the withdrawn bags were physically picked from. Optional:
  // any shortfall is auto-trimmed from the lot's largest placements. Applied
  // here (not at create) so cancelled withdrawals never touch placements.
  picked_from: z
    .array(z.object({ rack_id: z.string().uuid(), bags: z.number().int().positive() }))
    .optional(),
});
export type FinalizeOutboundRequest = z.infer<typeof FinalizeOutboundRequest>;

export const OutboundEventResponse = z.object({
  id: z.string().uuid(),
  lot_id: z.string().uuid(),
  lot_number: z.string(),
  facility_id: z.string().uuid(),
  withdrawal_type: WithdrawalType,
  quantity_withdrawn_bags: z.number(),
  outbound_weight_kg: z.number().nullable(),
  outbound_date: z.string(),
  receiving_party_id: z.string().uuid().nullable(),
  receiving_party_name: z.string().nullable(),
  owner_party_id_snapshot: z.string().uuid().nullable(),
  owner_party_name: z.string().nullable(),
  vehicle_number: z.string().nullable(),
  driver_name: z.string().nullable(),
  driver_phone: z.string().nullable(),
  bilty_number: z.string().nullable(),
  dispatch_note_number: z.string().nullable(),
  invoice_id: z.string().uuid().nullable(),
  credit_authorized_at: z.string().nullable(),
  gate_exited_at: z.string().nullable(),
  gate_count: z.number().nullable(),
  gate_mismatch_flag: z.boolean(),
  status: OutboundStatus,
  notes: z.string().nullable(),
  prorated_inbound_weight_kg: z.number().nullable(),
  weight_variance_pct: z.number().nullable(),
  created_at: z.string(),
  created_by_name: z.string(),
});
export type OutboundEventResponse = z.infer<typeof OutboundEventResponse>;
