import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Send, Users } from 'lucide-react';
import { post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Modal } from './ui';
import { UpgradeNote } from './Plan';
import MessageComposer, { draftPayload, draftValid, emptyDraft, type MessageDraft } from './MessageComposer';

/** Send an email or WhatsApp to the leads selected in the list. Runs as a campaign in the background. */
export default function BulkMessageModal({ ids, channel, open, onClose, onSent }: { ids: string[]; channel: 'EMAIL' | 'WHATSAPP'; open: boolean; onClose: () => void; onSent: () => void }) {
  const qc = useQueryClient();
  const { hasFeature, can } = useAuth();
  const [draft, setDraft] = useState<MessageDraft>(emptyDraft(channel));
  useEffect(() => { if (open) setDraft(emptyDraft(channel)); }, [open, channel]);
  const { data: audience } = useQuery({
    queryKey: ['audience', 'ids', draft.channel, ids.join(',')], enabled: open && hasFeature('campaigns'),
    queryFn: () => post<{ count: number; total: number; optedOut: number }>('/campaigns/audience', { channel: draft.channel, filters: { ids } }),
  });
  const send = useMutation({
    mutationFn: () => post('/campaigns/quick', { ids, ...draftPayload(draft) }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['campaigns'] });
      toast.success(`Sending to ${audience?.count ?? ids.length} lead(s). Messages go out in the background and appear on each lead's timeline.`, can('ADMIN', 'MANAGER') ? { action: { label: 'Track', onClick: () => window.dispatchEvent(new CustomEvent('lo:navigate', { detail: '/campaigns' })) } } : undefined);
      onSent(); onClose();
    },
  });
  const missing = audience ? ids.length - audience.total : 0;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={`Message ${ids.length} selected lead${ids.length === 1 ? '' : 's'}`}
      footer={hasFeature('campaigns') ? <><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!draftValid(draft) || !audience?.count || send.isPending} onClick={() => send.mutate()}><Send size={14} /> Send to {audience?.count ?? '…'}</button></> : undefined}>
      {!hasFeature('campaigns') ? <UpgradeNote feature="Bulk messaging" /> : (
        <div className="space-y-4">
          <MessageComposer draft={draft} onChange={setDraft} open={open} />
          <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
            <Users size={15} className="mt-0.5 shrink-0" />
            <p><b>{audience?.count ?? '…'}</b> will receive it.
              {missing > 0 && <> {missing} have no {draft.channel === 'EMAIL' ? 'email address' : 'phone number'}.</>}
              {!!audience?.optedOut && <> {audience.optedOut} opted out.</>}
              {can('ADMIN', 'MANAGER') && <> Progress shows in <Link to="/campaigns" className="text-brand-600 hover:underline">Campaigns</Link>.</>}</p>
          </div>
        </div>
      )}
    </Modal>
  );
}
