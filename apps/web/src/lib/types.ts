export type Role = 'ADMIN' | 'MANAGER' | 'AGENT';
export interface User { id: string; name: string; email: string; role: Role; phone?: string | null; active?: boolean; inRoundRobin?: boolean; _count?: { leads: number } }
export type Feature = 'automations' | 'customFields' | 'api' | 'webhooks' | 'sla' | 'campaigns' | 'whatsapp' | 'telephony' | 'slaEscalation';
export type PlanId = 'TRIAL' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';
export interface Plan { id: PlanId; name: string; priceMonthly: number; users: number; leads: number; features: Feature[]; tagline: string }
export interface OrgAccess { active: boolean; reason?: string; daysLeft?: number }
export interface Org {
  id: string; name: string; slug: string; plan: PlanId; planName: string; status: 'TRIALING' | 'ACTIVE' | 'PAST_DUE' | 'CANCELLED' | 'EXPIRED';
  trialEndsAt: string | null; currentPeriodEnd: string | null; access: OrgAccess; features: Feature[];
  limits: { users: number; leads: number }; usage: { users: number; leads: number };
}
export interface Me extends User { orgId: string; platformAdmin: boolean; org: Org; plans: Plan[] }
export interface Stage { id: string; name: string; order: number; color: string; type: 'OPEN' | 'WON' | 'LOST'; _count?: { leads: number } }
export interface Lead {
  id: string; firstName: string; lastName: string; email: string | null; phone: string | null; company: string | null;
  jobTitle: string | null; city: string | null; country: string | null; website: string | null; source: string; campaign: string | null;
  value: number; score: number; tags: string[]; custom: Record<string, any>; stageId: string; stage: Stage; ownerId: string | null;
  owner: Pick<User, 'id' | 'name' | 'email'> | null; lastActivityAt: string | null; firstResponseAt?: string | null; slaDueAt?: string | null; slaBreachedAt?: string | null; emailOptOut?: boolean; waOptOut?: boolean; convertedAt: string | null; createdAt: string; updatedAt: string;
}
export interface Activity { id: string; leadId: string; type: string; subject: string | null; body: string | null; meta: Record<string, any>; createdAt: string; user: { id: string; name: string } | null; externalId?: string | null; threadId?: string | null; mailboxId?: string | null }
export interface Task {
  id: string; title: string; description: string | null; type: string; priority: 'LOW' | 'MEDIUM' | 'HIGH'; status: 'OPEN' | 'DONE';
  dueAt: string; completedAt: string | null; leadId: string | null; assigneeId: string;
  lead: { id: string; firstName: string; lastName: string; company: string | null; phone: string | null } | null; assignee: { id: string; name: string };
}
export interface Condition { field: string; op: string; value: string }
export interface Action { type: string; params: Record<string, any> }
export interface Automation { id: string; name: string; active: boolean; trigger: string; conditions: Condition[]; actions: Action[]; runCount: number; lastRunAt: string | null }
export interface ScoringRule { id: string; name: string; field: string; op: string; value: string; points: number; active: boolean }
export interface Template { id: string; name: string; subject: string; body: string }
export interface FormField { name: string; label: string; type: string; required: boolean }
export interface LeadForm { id: string; name: string; title: string; description: string | null; source: string; active: boolean; submissions: number; fields: FormField[] }
export interface Paged<T> { total: number; page: number; pageSize: number; items: T[] }
export interface CustomField { id: string; key: string; label: string; type: 'text' | 'textarea' | 'number' | 'date' | 'select' | 'checkbox'; options: string[]; required: boolean; showInList: boolean; order: number }
export interface Notification { id: string; type: string; title: string; body: string | null; link: string | null; read: boolean; createdAt: string }
export interface SavedView { id: string; name: string; filters: Record<string, string>; shared: boolean; mine: boolean }
export interface Webhook { id: string; name: string; url: string; events: string[]; secret: string; active: boolean; source: string; ok: number; failed: number; createdAt: string }
export interface Campaign { id: string; name: string; channel: 'EMAIL' | 'WHATSAPP'; templateId: string | null; waTemplate: any; filters: Record<string, any>; status: string; audience: number; sentCount: number; failedCount: number; openCount: number; skippedCount: number; queuedCount: number; deliveredCount: number; bouncedCount: number; pauseReason: string | null; createdById: string | null; subject: string | null; body: string | null; mailboxId: string | null; createdAt: string; sentAt: string | null }
export type DeliveryStatus = 'QUEUED' | 'SENDING' | 'SENT' | 'DELIVERED' | 'OPENED' | 'READ' | 'BOUNCED' | 'FAILED' | 'SKIPPED';
export interface Delivery {
  id: string; leadId: string; channel: 'EMAIL' | 'WHATSAPP'; to: string | null; status: DeliveryStatus; error: string | null; attempts: number;
  sentAt: string | null; deliveredAt: string | null; openedAt: string | null; bouncedAt: string | null; failedAt: string | null; updatedAt: string;
  lead: { id: string; firstName: string; lastName: string; company: string | null } | null;
}
export interface DeliveryReport { campaign: Campaign; counts: Record<DeliveryStatus, number>; total: number; items: Delivery[] }
export interface QueueHealth { driver: 'rabbitmq' | 'memory'; connected: boolean; queues: { queue: string; ready: number; consumers: number; retrying: number; dead: number }[] }
export interface Mailbox {
  id: string; email: string; displayName: string; provider: 'imap' | 'google' | 'microsoft'; userId: string; user?: { id: string; name: string };
  imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; username: string;
  shared: boolean; createLeads: boolean; status: 'active' | 'error' | 'paused'; lastError: string | null; lastSyncAt: string | null;
  dailyLimit: number; sentToday: number; mine: boolean; createdAt: string;
}
export interface MailboxList { mailboxes: Mailbox[]; oauth: { google: boolean; microsoft: boolean } }
