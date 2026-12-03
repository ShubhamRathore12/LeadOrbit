import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from './api';
import type { MailboxList, Automation, CustomField, LeadForm, SavedView, ScoringRule, Stage, Template, User } from './types';

export const useStages = () => useQuery({ queryKey: ['stages'], queryFn: () => get<Stage[]>('/stages'), staleTime: 60_000 });
export const useUsers = () => useQuery({ queryKey: ['users'], queryFn: () => get<User[]>('/users'), staleTime: 60_000 });
export const useTemplates = () => useQuery({ queryKey: ['templates'], queryFn: () => get<Template[]>('/templates') });
export const useAutomations = () => useQuery({ queryKey: ['automations'], queryFn: () => get<Automation[]>('/automations') });
export const useScoringRules = () => useQuery({ queryKey: ['scoring-rules'], queryFn: () => get<ScoringRule[]>('/scoring-rules') });
export const useForms = () => useQuery({ queryKey: ['forms'], queryFn: () => get<LeadForm[]>('/forms') });
export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => get<Record<string, string>>('/settings'), staleTime: 60_000 });
export const useFacets = () => useQuery({ queryKey: ['facets'], queryFn: () => get<{ sources: string[]; tags: string[] }>('/leads/facets') });

export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
export const useCustomFields = () => useQuery({ queryKey: ['custom-fields'], queryFn: () => get<CustomField[]>('/custom-fields'), staleTime: 60_000 });
export const useViews = () => useQuery({ queryKey: ['views'], queryFn: () => get<SavedView[]>('/views') });
export const useMailboxes = () => useQuery({ queryKey: ['mailboxes'], queryFn: () => get<MailboxList>('/mailboxes'), staleTime: 30_000 });
