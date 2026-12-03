import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { CheckCircle2, Circle, Copy, KeyRound, MessageCircle, Phone, Plus, RefreshCw, Send, Trash2, Webhook as WebhookIcon, Zap } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { ago } from '../lib/format';
import { UpgradeNote } from '../components/Plan';
import { useAuth } from '../lib/auth';
import { Badge, Empty, Field, Modal, PageHeader, PageLoader, Tabs, Toggle } from '../components/ui';
import type { Webhook } from '../lib/types';

type Tab = 'overview' | 'whatsapp' | 'zapier' | 'webhooks' | 'telephony' | 'api';
interface Info {
  publicUrl: string; apiKey: string; events: string[]; smtp: { configured: boolean; host: string };
  whatsapp: { configured: boolean; phoneNumberId: string; businessAccountId: string; countryCode: string; accessToken: string; appSecret: string; verifyToken: string; webhookUrl: string };
  twilio: { configured: boolean; sid: string; from: string; token: string };
  exotel: { configured: boolean; sid: string; apiKey: string; apiToken: string; callerId: string; subdomain: string; inboundUrl: string };
  telephonyProvider: '' | 'twilio' | 'exotel';
}

const copy = (t: string) => navigator.clipboard.writeText(t).then(() => toast.success('Copied'));
const CopyBox = ({ value, label }: { value: string; label?: string }) => (
  <div>{label && <p className="label">{label}</p>}<div className="flex gap-2"><code className="flex-1 truncate rounded-lg bg-slate-100 px-3 py-2 text-xs">{value}</code><button className="btn-secondary btn-sm" onClick={() => copy(value)}><Copy size={13} /></button></div></div>
);
const Status = ({ ok, ready }: { ok: boolean; ready?: boolean }) => ready ? <Badge className="!bg-sky-50 !text-sky-700"><CheckCircle2 size={12} /> Ready</Badge> : ok ? <Badge className="!bg-emerald-50 !text-emerald-700"><CheckCircle2 size={12} /> Connected</Badge> : <Badge><Circle size={10} /> Not connected</Badge>;

function Overview({ info, go }: { info: Info; go: (t: Tab) => void }) {
  const cards: { t: Tab; icon: any; color: string; name: string; desc: string; ok: boolean; ready?: boolean }[] = [
    { t: 'whatsapp', icon: MessageCircle, color: 'bg-green-100 text-green-700', name: 'WhatsApp Business', desc: 'Two-way chat inbox, templates, bulk campaigns, auto-create leads from inbound messages.', ok: info.whatsapp.configured },
    { t: 'zapier', icon: Zap, color: 'bg-orange-100 text-orange-700', name: 'Zapier · Make · n8n · Pabbly', desc: 'Connect 6,000+ apps: Facebook/Google Lead Ads, Sheets, Calendly, Typeform, Slack…', ok: true, ready: true },
    { t: 'webhooks', icon: WebhookIcon, color: 'bg-violet-100 text-violet-700', name: 'Webhooks', desc: 'Push signed real-time events to any URL when leads, tasks or activities change.', ok: true, ready: true },
    { t: 'telephony', icon: Phone, color: 'bg-sky-100 text-sky-700', name: 'Telephony (Exotel / Twilio)', desc: 'Click-to-call, inbound call capture, recordings and call logs on the lead timeline.', ok: info.exotel.configured || info.twilio.configured },
    { t: 'api', icon: KeyRound, color: 'bg-slate-100 text-slate-700', name: 'REST API', desc: 'Create, update, search leads and log activities from your own systems.', ok: true, ready: true },
  ];
  return (
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
      {cards.map((c) => (
        <button key={c.t} onClick={() => go(c.t)} className="card p-4 text-left transition hover:ring-slate-300">
          <div className="flex items-start justify-between"><span className={clsx('rounded-lg p-2', c.color)}><c.icon size={20} /></span><Status ok={c.ok} ready={c.ready} /></div>
          <p className="mt-3 font-semibold">{c.name}</p><p className="mt-1 text-sm text-slate-500">{c.desc}</p>
        </button>
      ))}
      <div className="card p-4">
        <div className="flex items-start justify-between"><span className="rounded-lg bg-rose-100 p-2 text-rose-700"><Send size={20} /></span><Status ok={info.smtp.configured} /></div>
        <p className="mt-3 font-semibold">Email (SMTP)</p><p className="mt-1 text-sm text-slate-500">Set <code>SMTP_*</code> in <code>apps/api/.env</code> (Gmail, SES, SendGrid, Zoho…). Until then emails are logged as simulated.</p>
      </div>
    </div>
  );
}

function WhatsAppTab({ info }: { info: Info }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ waPhoneNumberId: '', waBusinessAccountId: '', waAccessToken: '', waAppSecret: '', waCountryCode: '91' });
  useEffect(() => setF({ waPhoneNumberId: info.whatsapp.phoneNumberId, waBusinessAccountId: info.whatsapp.businessAccountId, waAccessToken: info.whatsapp.accessToken, waAppSecret: info.whatsapp.appSecret, waCountryCode: info.whatsapp.countryCode }), [info]);
  const save = useMutation({ mutationFn: () => patch('/integrations', f), onSuccess: () => { qc.invalidateQueries({ queryKey: ['integrations'] }); toast.success('WhatsApp settings saved'); } });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <div className="card space-y-3 p-5">
        <div className="flex items-center justify-between"><h3 className="font-semibold">WhatsApp Cloud API (Meta)</h3><Status ok={info.whatsapp.configured} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Phone number ID *"><input className="input" value={f.waPhoneNumberId} onChange={set('waPhoneNumberId')} /></Field>
          <Field label="WhatsApp Business Account ID"><input className="input" value={f.waBusinessAccountId} onChange={set('waBusinessAccountId')} placeholder="Needed to list templates" /></Field>
          <Field label="Permanent access token *" className="sm:col-span-2"><input className="input" value={f.waAccessToken} onChange={set('waAccessToken')} placeholder="System user token with whatsapp_business_messaging" /></Field>
          <Field label="App secret (verifies webhook signatures)"><input className="input" value={f.waAppSecret} onChange={set('waAppSecret')} /></Field>
          <Field label="Default country code"><input className="input" value={f.waCountryCode} onChange={set('waCountryCode')} /></Field>
        </div>
        <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button>
      </div>
      <div className="card space-y-3 p-5">
        <h3 className="font-semibold">Webhook setup in Meta</h3>
        <ol className="list-inside list-decimal space-y-1 text-sm text-slate-600">
          <li>developers.facebook.com → your app → WhatsApp → Configuration</li>
          <li>Paste the callback URL and verify token below</li>
          <li>Subscribe to the <b>messages</b> field</li>
        </ol>
        <CopyBox label="Callback URL" value={info.whatsapp.webhookUrl} />
        <CopyBox label="Verify token" value={info.whatsapp.verifyToken || 'Save settings once to generate'} />
        <p className="text-xs text-slate-500">The callback URL must be publicly reachable over HTTPS. Set <code>PUBLIC_URL</code> in <code>apps/api/.env</code> (use ngrok or Cloudflare Tunnel for local testing).</p>
      </div>
    </div>
  );
}

function ZapierTab({ info }: { info: Info }) {
  const base = `${info.publicUrl}/api/v1`;
  const recipes = [
    ['Facebook / Instagram Lead Ads', 'New Lead → LeadOrbit: Create or Update Lead'],
    ['Google Ads lead forms', 'New Lead → LeadOrbit: Create or Update Lead'],
    ['Google Sheets', 'New Row → Create Lead · or LeadOrbit New Lead → Add Row'],
    ['Calendly / Cal.com', 'Invitee Created → Add Activity (meeting) + Update Stage'],
    ['Slack / Teams', 'LeadOrbit Lead Stage Changed → Post message to #sales'],
    ['Razorpay / Stripe', 'Payment Captured → Update Lead stage to Won'],
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card space-y-4 p-5">
        <h3 className="flex items-center gap-2 font-semibold"><Zap size={16} className="text-orange-500" /> Connect Zapier, Make, n8n or Pabbly</h3>
        <ol className="list-inside list-decimal space-y-1.5 text-sm text-slate-600">
          <li><b>Triggers (instant):</b> use “Webhooks by Zapier → Catch Hook” (or Make/n8n Webhook), then add that URL in the <b>Webhooks</b> tab and pick events.</li>
          <li><b>Actions:</b> use “Webhooks by Zapier → POST” to the endpoints below with header <code>x-api-key</code>.</li>
          <li><b>Native Zapier app:</b> the ready-made app in <code>integrations/zapier</code> adds LeadOrbit triggers/actions with a single <code>zapier push</code>.</li>
        </ol>
        <CopyBox label="API key (header x-api-key)" value={info.apiKey} />
        <CopyBox label="Create or update lead (POST)" value={`${base}/leads`} />
        <CopyBox label="Add activity (POST)" value={`${base}/leads/{id}/activities`} />
        <CopyBox label="Find lead (GET)" value={`${base}/leads/search?email=…&phone=…`} />
        <CopyBox label="REST hook subscribe (POST {url, event})" value={`${base}/hooks`} />
      </div>
      <div className="card p-5">
        <h3 className="mb-3 font-semibold">Popular recipes</h3>
        <div className="divide-y divide-slate-100">{recipes.map(([a, b]) => <div key={a} className="py-2.5"><p className="text-sm font-medium">{a}</p><p className="text-xs text-slate-500">{b}</p></div>)}</div>
      </div>
    </div>
  );
}

function WebhooksTab({ info }: { info: Info }) {
  const qc = useQueryClient();
  const { data: hooks, isLoading } = useQuery({ queryKey: ['webhooks'], queryFn: () => get<Webhook[]>('/webhooks') });
  const [modal, setModal] = useState(false);
  const [logs, setLogs] = useState<Webhook | null>(null);
  const [f, setF] = useState({ name: '', url: '', events: ['lead.created'] as string[] });
  const refresh = () => qc.invalidateQueries({ queryKey: ['webhooks'] });
  const create = useMutation({ mutationFn: () => post('/webhooks', f), onSuccess: () => { refresh(); setModal(false); toast.success('Webhook added'); } });
  const toggle = useMutation({ mutationFn: (h: Webhook) => patch(`/webhooks/${h.id}`, { active: !h.active }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => del(`/webhooks/${id}`), onSuccess: refresh });
  const test = useMutation({ mutationFn: (id: string) => post(`/webhooks/${id}/test`), onSuccess: (d: any) => { refresh(); d.success ? toast.success(`Delivered (HTTP ${d.statusCode})`) : toast.error(`Failed: ${d.statusCode ?? ''} ${d.response ?? ''}`.slice(0, 140)); } });
  const { data: deliveries } = useQuery({ queryKey: ['deliveries', logs?.id], queryFn: () => get<any[]>(`/webhooks/${logs!.id}/deliveries`), enabled: !!logs, refetchInterval: 4000 });
  const retry = useMutation({ mutationFn: (id: string) => post(`/webhook-deliveries/${id}/retry`), onSuccess: () => qc.invalidateQueries({ queryKey: ['deliveries'] }) });

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between"><p className="text-sm text-slate-500">Each request is signed: <code>X-LeadOrbit-Signature: sha256=HMAC(secret, body)</code>. Failed deliveries retry 3 times.</p><button className="btn-primary btn-sm" onClick={() => { setF({ name: '', url: '', events: ['lead.created'] }); setModal(true); }}><Plus size={14} /> Add webhook</button></div>
      {isLoading ? <PageLoader /> : !hooks?.length ? <div className="card"><Empty icon={<WebhookIcon />} title="No webhooks" hint="Send events to Zapier, Make, n8n, Slack or your own server." /></div> : hooks.map((h) => (
        <div key={h.id} className="card p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1"><p className="font-medium">{h.name} {h.source !== 'manual' && <Badge>{h.source}</Badge>}</p><p className="truncate text-xs text-slate-500">{h.url}</p></div>
            <span className="text-xs text-emerald-600">{h.ok} ok</span><span className="text-xs text-rose-600">{h.failed} failed</span>
            <Toggle checked={h.active} onChange={() => toggle.mutate(h)} />
            <button className="btn-secondary btn-sm" disabled={test.isPending} onClick={() => test.mutate(h.id)}><Send size={13} /> Test</button>
            <button className="btn-secondary btn-sm" onClick={() => setLogs(h)}>Logs</button>
            <button className="btn-ghost btn-sm hover:text-red-600" onClick={() => confirm('Delete webhook?') && remove.mutate(h.id)}><Trash2 size={13} /></button>
          </div>
          <div className="mt-2 flex flex-wrap gap-1">{h.events.map((e) => <Badge key={e}>{e === '*' ? 'all events' : e}</Badge>)}</div>
          <div className="mt-2 flex items-center gap-2 text-xs text-slate-500">Secret: <code className="rounded bg-slate-100 px-1">{h.secret.slice(0, 12)}…</code><button className="text-brand-600" onClick={() => copy(h.secret)}>copy</button></div>
        </div>
      ))}
      <Modal open={modal} onClose={() => setModal(false)} title="Add webhook" footer={<><button className="btn-secondary" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" disabled={!f.name || !f.url || !f.events.length || create.isPending} onClick={() => create.mutate()}>Add</button></>}>
        <div className="space-y-3">
          <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Zapier — new leads to Sheets" /></Field>
          <Field label="Endpoint URL"><input className="input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://hooks.zapier.com/hooks/catch/…" /></Field>
          <div><p className="label">Events</p>
            <label className="mb-1 flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={f.events.includes('*')} onChange={(e) => setF({ ...f, events: e.target.checked ? ['*'] : [] })} /> All events</label>
            {!f.events.includes('*') && <div className="grid grid-cols-2 gap-1">{info.events.map((ev) => <label key={ev} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.events.includes(ev)} onChange={(e) => setF({ ...f, events: e.target.checked ? [...f.events, ev] : f.events.filter((x) => x !== ev) })} /><code className="text-xs">{ev}</code></label>)}</div>}
          </div>
        </div>
      </Modal>
      <Modal open={!!logs} onClose={() => setLogs(null)} size="xl" title={`Deliveries — ${logs?.name}`}>
        {!deliveries?.length ? <p className="py-6 text-center text-sm text-slate-400">No deliveries yet</p> : (
          <div className="divide-y divide-slate-100">{deliveries.map((d) => (
            <details key={d.id} className="py-2">
              <summary className="flex cursor-pointer items-center gap-3 text-sm">
                <span className={clsx('h-2 w-2 rounded-full', d.success ? 'bg-emerald-500' : 'bg-rose-500')} /><code className="text-xs">{d.event}</code>
                <span className="text-xs text-slate-500">HTTP {d.statusCode ?? '—'} · {d.attempts} attempt(s) · {ago(d.createdAt)}</span>
                {!d.success && <button className="btn-ghost btn-sm ml-auto" onClick={(e) => { e.preventDefault(); retry.mutate(d.id); }}><RefreshCw size={12} /> Retry</button>}
              </summary>
              <pre className="mt-2 max-h-56 overflow-auto rounded-lg bg-ink-950 p-3 text-[11px] text-ink-100">{JSON.stringify(JSON.parse(d.payload), null, 2)}</pre>
              {d.response && <p className="mt-1 text-xs text-slate-500">Response: {d.response}</p>}
            </details>
          ))}</div>
        )}
      </Modal>
    </div>
  );
}

function TelephonyTab({ info }: { info: Info }) {
  const qc = useQueryClient();
  const { hasFeature } = useAuth();
  const blank = { telephonyProvider: '' as Info['telephonyProvider'], twilioSid: '', twilioToken: '', twilioFrom: '', exotelSid: '', exotelApiKey: '', exotelApiToken: '', exotelCallerId: '', exotelSubdomain: 'api.exotel.com' };
  const [f, setF] = useState(blank);
  useEffect(() => setF({
    telephonyProvider: info.telephonyProvider, twilioSid: info.twilio.sid, twilioToken: info.twilio.token, twilioFrom: info.twilio.from,
    exotelSid: info.exotel.sid, exotelApiKey: info.exotel.apiKey, exotelApiToken: info.exotel.apiToken, exotelCallerId: info.exotel.callerId, exotelSubdomain: info.exotel.subdomain || 'api.exotel.com',
  }), [info]);
  const save = useMutation({ mutationFn: () => patch('/integrations', f), onSuccess: () => { qc.invalidateQueries({ queryKey: ['integrations'] }); toast.success('Telephony saved'); } });
  const providers = [
    { id: '' as const, name: 'Automatic', desc: 'Use whichever provider is configured (Exotel first).' },
    { id: 'exotel' as const, name: 'Exotel', desc: 'Indian numbers, ExoPhones, local call rates.', ok: info.exotel.configured },
    { id: 'twilio' as const, name: 'Twilio', desc: 'Global numbers in 100+ countries.', ok: info.twilio.configured },
  ];
  return (
    <div className="max-w-3xl space-y-4">
      {!hasFeature('telephony') && <UpgradeNote feature="Cloud telephony" />}
      <div className="card space-y-3 p-5">
        <h3 className="font-semibold">Calling provider</h3>
        <p className="text-sm text-slate-500">Clicking <b>Call</b> on a lead rings the rep's phone first, then connects the lead. Duration, outcome and the recording are logged automatically. Each rep adds their number in Settings → General.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {providers.map((p) => (
            <button key={p.id} type="button" onClick={() => setF({ ...f, telephonyProvider: p.id })}
              className={clsx('rounded-xl border p-3 text-left transition', f.telephonyProvider === p.id ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-slate-200 hover:border-slate-300')}>
              <p className="flex items-center justify-between text-sm font-semibold">{p.name}{p.ok && <CheckCircle2 size={14} className="text-emerald-600" />}</p>
              <p className="mt-0.5 text-xs text-slate-500">{p.desc}</p>
            </button>
          ))}
        </div>
      </div>
      <div className="card space-y-3 p-5">
        <div className="flex items-center justify-between"><h3 className="font-semibold">Exotel</h3><Status ok={info.exotel.configured} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Account SID"><input className="input" value={f.exotelSid} onChange={(e) => setF({ ...f, exotelSid: e.target.value })} placeholder="yourcompany1" /></Field>
          <Field label="Region"><select className="input" value={f.exotelSubdomain} onChange={(e) => setF({ ...f, exotelSubdomain: e.target.value })}><option value="api.exotel.com">Singapore (api.exotel.com)</option><option value="api.in.exotel.com">Mumbai (api.in.exotel.com)</option></select></Field>
          <Field label="API key"><input className="input" value={f.exotelApiKey} onChange={(e) => setF({ ...f, exotelApiKey: e.target.value })} /></Field>
          <Field label="API token"><input className="input" value={f.exotelApiToken} onChange={(e) => setF({ ...f, exotelApiToken: e.target.value })} /></Field>
          <Field label="ExoPhone (caller ID)"><input className="input" value={f.exotelCallerId} onChange={(e) => setF({ ...f, exotelCallerId: e.target.value })} placeholder="0804xxxxxxx" /></Field>
        </div>
        <CopyBox label="Inbound calls — paste this into a Passthru applet in your Exotel call flow" value={info.exotel.inboundUrl} />
        <p className="text-xs text-slate-500">Inbound calls are matched to the lead by phone number. If no lead matches, a new lead is created with source "Phone call". Recordings are attached when Exotel posts the call status.</p>
      </div>
      <div className="card space-y-3 p-5">
        <div className="flex items-center justify-between"><h3 className="font-semibold">Twilio</h3><Status ok={info.twilio.configured} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Account SID"><input className="input" value={f.twilioSid} onChange={(e) => setF({ ...f, twilioSid: e.target.value })} /></Field>
          <Field label="Auth token"><input className="input" value={f.twilioToken} onChange={(e) => setF({ ...f, twilioToken: e.target.value })} /></Field>
          <Field label="Twilio caller number (E.164)"><input className="input" value={f.twilioFrom} onChange={(e) => setF({ ...f, twilioFrom: e.target.value })} placeholder="+14155550100" /></Field>
        </div>
      </div>
      <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save telephony settings</button>
      <p className="text-xs text-slate-500">Provider callbacks need <code>PUBLIC_URL</code> to be a public HTTPS address. Without a provider, the Call button uses the device dialer and the rep logs the outcome by hand.</p>
    </div>
  );
}

function ApiTab({ info }: { info: Info }) {
  const qc = useQueryClient();
  const rotate = useMutation({ mutationFn: () => post('/settings/rotate-api-key'), onSuccess: () => { qc.invalidateQueries({ queryKey: ['integrations'] }); toast.success('New API key generated'); } });
  const base = `${info.publicUrl}/api`;
  const endpoints = [
    ['GET', '/v1/me', 'Test authentication'],
    ['GET', '/v1/leads?limit=25&since=ISO', 'Newest leads (polling)'],
    ['GET', '/v1/leads/search?email=&phone=', 'Find leads'],
    ['GET', '/v1/leads/:id', 'Get a lead'],
    ['POST', '/v1/leads', 'Create or update (dedupes by email/phone). Accepts name, stage (name), ownerEmail, custom.{key}'],
    ['PATCH', '/v1/leads/:id', 'Update a lead'],
    ['POST', '/v1/leads/:id/activities', 'Log NOTE / CALL / EMAIL / MEETING / WHATSAPP / SMS'],
    ['POST', '/v1/tasks', 'Create task (leadId, assigneeEmail, dueAt)'],
    ['POST', '/v1/hooks', 'Subscribe a URL to an event'],
    ['DELETE', '/v1/hooks/:id', 'Unsubscribe'],
    ['GET', '/v1/stages · /v1/users · /v1/custom-fields', 'Reference data'],
  ];
  const curl = `curl -X POST ${base}/v1/leads \\\n  -H "x-api-key: ${info.apiKey}" -H "Content-Type: application/json" \\\n  -d '{"name":"Asha Verma","email":"asha@example.com","phone":"+919800000000","source":"Facebook Ads","stage":"New","ownerEmail":"rohan@leadorbit.io"}'`;
  return (
    <div className="max-w-4xl space-y-4">
      <div className="card space-y-3 p-5">
        <h3 className="flex items-center gap-2 font-semibold"><KeyRound size={16} /> API key</h3>
        <div className="flex gap-2"><code className="flex-1 truncate rounded-lg bg-slate-100 px-3 py-2 text-sm">{info.apiKey}</code><button className="btn-secondary" onClick={() => copy(info.apiKey)}><Copy size={14} /></button><button className="btn-secondary" onClick={() => confirm('Rotate key? Existing integrations will stop working.') && rotate.mutate()}><RefreshCw size={14} /> Rotate</button></div>
        <pre className="overflow-x-auto rounded-lg bg-ink-950 p-3 text-xs text-ink-100">{curl}</pre>
      </div>
      <div className="card overflow-hidden">
        <table className="w-full"><thead className="bg-slate-50"><tr><th className="th w-20">Method</th><th className="th">Path</th><th className="th">Description</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{endpoints.map(([m, p, d]) => <tr key={m + p}><td className="td"><Badge className={m === 'GET' ? '!bg-sky-50 !text-sky-700' : m === 'DELETE' ? '!bg-rose-50 !text-rose-700' : '!bg-emerald-50 !text-emerald-700'}>{m}</Badge></td><td className="td font-mono text-xs">/api{p}</td><td className="td text-slate-600">{d}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

export default function Integrations() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'overview';
  const { data: info, isLoading } = useQuery({ queryKey: ['integrations'], queryFn: () => get<Info>('/integrations') });
  const go = (t: Tab) => setParams({ tab: t });
  return (
    <>
      <PageHeader title="Integrations" subtitle="Connect WhatsApp, telephony, Zapier and thousands of apps" />
      <Tabs value={tab} onChange={go} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'whatsapp', label: 'WhatsApp' }, { id: 'zapier', label: 'Zapier & no-code' }, { id: 'webhooks', label: 'Webhooks' }, { id: 'telephony', label: 'Telephony' }, { id: 'api', label: 'REST API' }]} />
      <div className="mt-5">
        {isLoading || !info ? <PageLoader /> : <>
          {tab === 'overview' && <Overview info={info} go={go} />}
          {tab === 'whatsapp' && <WhatsAppTab info={info} />}
          {tab === 'zapier' && <ZapierTab info={info} />}
          {tab === 'webhooks' && <WebhooksTab info={info} />}
          {tab === 'telephony' && <TelephonyTab info={info} />}
          {tab === 'api' && <ApiTab info={info} />}
        </>}
      </div>
    </>
  );
}
