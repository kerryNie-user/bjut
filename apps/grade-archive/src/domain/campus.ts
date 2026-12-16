import { z } from "zod";

export const mailMessageSchema = z.object({ text: z.string() });

export const inboxSchema = z.object({
  total: z.number().int().nonnegative(),
  messages: z.array(z.object({
    id: z.string().min(1),
    subject: z.string(),
    from: z.string(),
    receivedAt: z.iso.datetime({ offset: true }),
    unread: z.boolean(),
    summary: z.string().optional(),
  })),
});

export const mailOverviewSchema = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  unread: z.number().int().nonnegative(),
  mailboxes: z.array(z.object({
    id: z.string(),
    address: z.string(),
    unread: z.number().int().nonnegative(),
    inbox: inboxSchema.optional(),
    notice: z.string().optional(),
  })),
});

export const networkBillingSchema = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  balance: z.number().nullable(),
  traffic: z.object({
    used: z.string().optional(),
    available: z.string().optional(),
  }).optional(),
  source: z.enum(["jfself", "my"]),
  subscriptions: z.array(z.object({
    name: z.string().min(1),
    status: z.string().optional(),
    price: z.string().optional(),
    period: z.string().optional(),
    usage: z.string().optional(),
    description: z.string().optional(),
  })).nullable(),
  notice: z.string().optional(),
});

export type Inbox = z.infer<typeof inboxSchema>;
export type MailMessage = z.infer<typeof mailMessageSchema>;
export type MailOverview = z.infer<typeof mailOverviewSchema>;
export type NetworkBilling = z.infer<typeof networkBillingSchema>;
