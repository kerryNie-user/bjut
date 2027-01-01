import { z } from "zod";

const recipients = {
  to: z.array(z.string()).optional(),
  cc: z.array(z.string()).optional(),
  replyTo: z.array(z.string()).optional(),
};
export const mailMessageSchema = z.object({
  ...recipients, text: z.string(), readSynced: z.boolean().optional(),
  attachmentCount: z.number().int().nonnegative().optional(),
  attachments: z.array(z.object({
    id: z.string().min(1), name: z.string().min(1), size: z.number().int().nonnegative().optional(),
  })).optional(),
});

export type ReplyQuote = { attribution: string; text: string };

export type OutgoingMail = {
  requestId: string;
  mailboxId: string;
  sender: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  history?: ReplyQuote[];
  replyToId?: string;
  replyStart?: number;
  attachments: Array<{ name: string; data: string }>;
};

export const inboxSchema = z.object({
  total: z.number().int().nonnegative(),
  messages: z.array(z.object({
    id: z.string().min(1),
    subject: z.string(),
    from: z.string(),
    receivedAt: z.iso.datetime({ offset: true }),
    unread: z.boolean(),
    summary: z.string().optional(),
    pageStart: z.number().int().positive().optional(),
    ...recipients,
  })),
});

export const mailOverviewSchema = z.object({
  checkedAt: z.iso.datetime({ offset: true }),
  unread: z.number().int().nonnegative(),
  mailboxes: z.array(z.object({
    id: z.string(),
    address: z.string(),
    unread: z.number().int().nonnegative(),
    contactBook: z.object({ scope: z.string(), names: z.record(z.string(), z.string()) }).optional(),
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

// Ignore delayed history after a refresh and tolerate an overlapping page
// when mail arrived between the two requests.
export function appendMailPage(current: Inbox, page: Inbox, start: number): Inbox {
  if (current.messages.length !== start) return current;
  const seen = new Set(current.messages.map(m => m.id));
  const messages = [...current.messages];
  for (const row of page.messages) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    messages.push({ ...row, pageStart: start });
  }
  return { total: page.total, messages };
}

// Keep an already loaded tail when the server only prepended new mail.
// For deletions or an unrelated page, fall back to the fresh index.
export function refreshMailPage(current: Inbox | undefined, first: Inbox): Inbox {
  const size = first.messages.length;
  if (!current || !size || first.total <= size) return first;
  const added = first.total - current.total;
  if (added < 0 || added >= size || current.messages.length <= size - added) return first;
  if (first.messages.slice(added).some((m, i) => current.messages[i]?.id !== m.id)) return first;
  const tail = current.messages.slice(size - added).map((m, i) => ({
    ...m, pageStart: size + Math.floor(i / size) * size,
  }));
  return { ...first, messages: [...first.messages, ...tail] };
}

export function withReadMessage(data: MailOverview, mailboxId: string, id: string): MailOverview {
  const box = data.mailboxes.find(item => item.id === mailboxId);
  const inbox = box?.inbox;
  if (!box || !inbox?.messages.some(item => item.id === id && item.unread)) return data;
  const messages = inbox.messages.map(item => item.id === id ? { ...item, unread: false } : item);
  const updated = { ...box, unread: Math.max(0, box.unread - 1), inbox: { ...inbox, messages } };
  const mailboxes = data.mailboxes.map(item => item === box ? updated : item);
  return { ...data, unread: mailboxes.reduce((sum, item) => sum + item.unread, 0), mailboxes };
}
